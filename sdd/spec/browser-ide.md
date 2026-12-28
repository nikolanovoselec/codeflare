# Browser IDE

A full code-server browser editor for an advanced running session. The editor opens that session's workspace, stays isolated from every other session, and uses the existing authenticated session-container path.

**Domain owner:** Worker editor route, container host proxy, editor lifecycle supervisor, and header launch control

### Key Concepts

- **Browser IDE** -- The per-session code-server editor defined in the [glossary](glossary.md#glossary).
- **Session isolation** -- Editor routing, live databases, extension runtime state, server state, and workspace selection belong to one session. Only bounded UI-preference and user-extension manifests are shared through the user's storage identity; extension bytes remain session-local.
- **Lazy start** -- The editor consumes resources only after an eligible user first opens it.
- **Editor activity** -- Any message sent from the browser editor to the session counts as input for the same idle policy used by terminal input.

### Out of Scope

- A separate editor deployment, container, authentication system, or origin.
- Cross-session persistence of live editor databases, extension bytes or runtime state, SecretStorage, authentication, chat history, logs, or settings outside the two bounded manifests.
- Desktop remote-development protocols or a graphical desktop surface.
- Parsing the upstream editor protocol to classify messages.

### Domain Dependencies

- [REQ-SESSION-001](session-lifecycle.md#req-session-001-session-creation-with-name-and-agent-type) -- the editor runs inside the selected session container.
- [REQ-VAULT-005](vault.md#req-vault-005-worker-proxy-exposes-the-in-container-vault-editor) -- the editor reuses the authenticated container-proxy boundary.
- [REQ-STOR-004](storage.md#req-stor-004-initial-sync-restores-files-on-container-start) -- workspace files use the existing persistence lifecycle.
- [REQ-SEC-007](security.md#req-sec-007-rate-limiting-infrastructure) -- editor WebSocket upgrades share the connection budget.
- [REQ-SEC-008](security.md#req-sec-008-security-headers-on-every-response) -- editor responses use same-origin framing controls.
- [REQ-AGENT-004](agents.md#req-agent-004-two-session-modes-standard-and-pro) -- editor availability follows advanced session mode.

---

### REQ-IDE-001: Per-session browser IDE served through the Worker proxy

**Intent:** An authenticated user can open a full editor for a valid selected session without introducing another deployment or authentication boundary.

**Applies To:** User

**Acceptance Criteria:**

1. Malformed or missing session identifiers are rejected before container access. <!-- @impl: src/index.ts::dispatch --> <!-- @impl: src/routes/vscode-validation.ts::validateVscodeRoute --> <!-- @test: src/__tests__/index.test.ts (REQ-IDE-001 AC1: %s returns an API 404 without Container I/O) --> <!-- @test: src/__tests__/routes/vscode-validation.test.ts (validateVscodeRoute (REQ-IDE-001, REQ-IDE-002)) -->
2. Unauthenticated editor access is rejected, and requests from disallowed origins are forbidden. <!-- @impl: src/routes/vscode.ts::handleVscodeRequest --> <!-- @test: src/__tests__/routes/vscode-auth-chain.test.ts (handleVscodeRequest auth chain + forwarding (REQ-IDE-001, REQ-IDE-002)) -->
3. Editor pages, assets, service workers, cookies and sockets use the selected session's browser location. Root-relative redirects are rewritten under that location; other redirect forms are not normalized. <!-- @impl: src/routes/vscode.ts::handleVscodeRequest --> <!-- @impl: host/src/request-router.ts::createRequestHandler --> <!-- @impl: host/src/upgrade-dispatcher.ts::createUpgradeDispatcher --> <!-- @test: src/__tests__/routes/vscode-auth-chain.test.ts (REQ-IDE-001 AC3: forwards the external path and exact query with canonical host identity) --> <!-- @test: src/__tests__/routes/vscode-auth-chain.test.ts (REQ-IDE-001 AC3: preserves an allowlisted caller Origin for code-server to compare independently) --> <!-- @test: host/__tests__/request-router.test.js (REQ-IDE-001 AC3: code-server HTTP caller routing and proxy identity) --> <!-- @test: host/__tests__/browser-ide-upgrade.test.js (REQ-IDE-001 AC3: code-server WebSocket caller routing and proxy identity) --> <!-- @manual: On the deployed integration image, verify redirects, service-worker scope, cookie paths, assets, and reconnect URLs remain under /api/vscode/<sessionId> on three fresh sessions. -->
4. Editor content may be framed only by the same origin. <!-- @impl: src/index.ts::withSecurityHeaders --> <!-- @test: src/__tests__/security/early-return-security.test.ts (REQ-IDE-001 AC4: a vscode proxy response carries SAMEORIGIN + frame-ancestors CSP) -->
5. A session not owned by the user is unavailable, and stopped or unhealthy sessions do not forward editor traffic. <!-- @impl: src/routes/vscode.ts::handleVscodeRequest --> <!-- @test: src/__tests__/routes/vscode-auth-chain.test.ts (handleVscodeRequest auth chain + forwarding (REQ-IDE-001, REQ-IDE-002)) -->
6. Normal editor protocol messages of at least 256 KiB pass byte-for-byte without a payload-limit disconnect. <!-- @impl: host/src/vscode-proxy.ts::createVscodeWebSocketServer --> <!-- @test: host/__tests__/openvscode-proxy.test.js (REQ-IDE-001: accepts a 256 KiB binary protocol message intact without a 1009 close) -->
7. A path for any session other than the selected session never reaches the editor. <!-- @impl: host/src/vscode-proxy.ts::vscodeUpstreamPath --> <!-- @impl: host/src/request-router.ts::createRequestHandler --> <!-- @impl: host/src/upgrade-dispatcher.ts::createUpgradeDispatcher --> <!-- @test: host/__tests__/openvscode-proxy.test.js (vscodeUpstreamPath / REQ-IDE-001 AC7 (exact session prefix strip)) --> <!-- @test: host/__tests__/request-router.test.js (REQ-IDE-001 AC7: rejects a mismatched session prefix without contacting code-server) --> <!-- @test: host/__tests__/browser-ide-upgrade.test.js (REQ-IDE-001 AC7: rejects a mismatched session prefix before opening a code-server socket) -->

**Constraints:**

- The editor reuses the session container and existing authenticated proxy boundary.
- Authorized WebSocket upgrades use native Durable Object `Stub.fetch` response transport, not RPC serialization. <!-- @impl: src/routes/vscode.ts::handleVscodeRequest --> <!-- @impl: src/container/index.ts::fetch --> <!-- @test: src/__tests__/routes/vscode-auth-chain.test.ts (REQ-IDE-001 AC3/AC6: %s native DO fetch returns a live 101 and echoes 256 KiB beneath the exact session URL) --> <!-- @test: src/__tests__/container/index.test.ts (REQ-IDE-001 AC3/AC6 / REQ-SESSION-012 AC4: native %s upgrade survives SDK running=%s without restarting) -->
- The Container fetch path forwards only to the existing private port and never starts a replacement runtime.
- Ordinary IDE HTTP requests retain existing-port RPC forwarding. The authenticated [standalone recovery document](#req-ide-067-live-pi-attachment-selection-in-the-browser-ide) is served by the Worker without forwarding. <!-- @impl: src/routes/vscode.ts::handleVscodeRequest --> <!-- @impl: src/container/index.ts::fetch --> <!-- @test: src/__tests__/routes/vscode-auth-chain.test.ts (REQ-SESSION-012 AC4: an owning IDE session is forwarded without the auto-starting SDK fetch) --> <!-- @test: src/__tests__/routes/vscode-auth-chain.test.ts (recovers the selected tab without replaying its Pi selection or forwarding to the editor) -->
- The editor listens only inside the container; it has no independently reachable network surface.
- The pinned MIT-licensed code-server release remains unmodified under [AD119](../../documentation/decisions/README.md#ad119-replace-openvscode-with-pinned-code-server-behind-the-existing-session-proxy).

**Priority:** P2

**Dependencies:** [REQ-SESSION-001](session-lifecycle.md#req-session-001-session-creation-with-name-and-agent-type), [REQ-VAULT-005](vault.md#req-vault-005-worker-proxy-exposes-the-in-container-vault-editor), [REQ-SEC-008](security.md#req-sec-008-security-headers-on-every-response)

**Verification:** Automated: [vscode-validation.test.ts](../../src/__tests__/routes/vscode-validation.test.ts), [vscode-auth-chain.test.ts](../../src/__tests__/routes/vscode-auth-chain.test.ts), [request-router.test.js](../../host/__tests__/request-router.test.js), [browser-ide-upgrade.test.js](../../host/__tests__/browser-ide-upgrade.test.js), [early-return-security.test.ts](../../src/__tests__/security/early-return-security.test.ts), [openvscode-proxy.test.js](../../host/__tests__/openvscode-proxy.test.js), [Container forwarding](../../src/__tests__/container/index.test.ts), [missing editor path dispatch](../../src/__tests__/index.test.ts); Manual: [Fresh-session proxy-scope check](browser-ide.md#req-ide-001-per-session-browser-ide-served-through-the-worker-proxy)

**Status:** Implemented

---

### REQ-IDE-002: Session-isolated IDE, not bucket-stable

**Intent:** Each session receives an independent live editor for its own workspace while bounded UI-preference and user-extension manifests follow the user without persisting live editor databases or extension bytes.

**Applies To:** User

**Acceptance Criteria:**

1. Editor routing selects only the requested session and never substitutes a shared storage identity. <!-- @impl: src/routes/vscode-validation.ts::validateVscodeRoute --> <!-- @test: src/__tests__/routes/vscode-validation.test.ts (REQ-IDE-002: a valid route result carries a sessionId and never a bucketToken) -->
2. Opening different sessions yields independent workspace and live editor-state roots without reusing a live database. <!-- @impl: entrypoint.sh::_openvscode_launch_once --> <!-- @test: host/__tests__/entrypoint-openvscode.test.js (REQ-IDE-002 AC2: separate session launches use independent workspace and editor-state roots) -->
3. The snapshot's persisted settings and workspace state contain exactly allowlisted theme and keyboard-layout values plus schema-valid Explorer/open-file resources. <!-- @impl: scripts/browser-ide-ui-state.py::capture --> <!-- @impl: scripts/browser-ide-ui-state.py::safe_setting_value --> <!-- @impl: scripts/browser-ide-ui-state.py::safe_state_value --> <!-- @test: host/__tests__/browser-ide-ui-state.test.js (REQ-IDE-002: captures and restores only allowlisted theme, editor, and Explorer state) --> <!-- @test: host/__tests__/browser-ide-ui-state.test.js (REQ-IDE-002: persists the selected keyboard layout without broad settings state) --> <!-- @test: host/__tests__/browser-ide-ui-state.test.js (REQ-IDE-002: excludes unknown fields and opaque strings from allowlisted state rows) -->
4. Every restored file resource resolves canonically inside the session workspace. <!-- @impl: scripts/browser-ide-ui-state.py::restore --> <!-- @test: host/__tests__/browser-ide-ui-state.test.js (REQ-IDE-002: excludes allowlisted rows whose file resources escape directly or through a symlink) -->
5. Launching from the header always opens the active session rather than another running session. <!-- @impl: web-ui/src/components/Layout.tsx::handleVscodeOpen --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (the passed handler synchronously opens the validated session URL with its stable named target (REQ-IDE-002)) -->
6. Live databases, extension bytes, WAL/SHM files, workspace storage, global extension state, SecretStorage, authentication, chat history, logs, and unallowlisted User settings never enter persistent sync; only the bounded UI snapshot and bounded user-extension manifest do. <!-- @test: host/__tests__/entrypoint-rclone-filters.test.js (REQ-IDE-002 AC6: keeps live editor files out of sync while admitting the two bounded manifests) --> <!-- @impl: entrypoint.sh::RCLONE_FILTERS_COMMON --> <!-- @impl: scripts/browser-ide-ui-state.py::capture --> <!-- @impl: openvscode/agent-sidebar/src/extension-persistence.ts::captureExtensionManifest --> <!-- @test: host/__tests__/entrypoint-rclone-filters.test.js (REQ-IDE-002 AC6 / REQ-STOR-031 AC1: syncs bounded Browser IDE manifests and managed policy) --> <!-- @test: host/__tests__/browser-ide-ui-state.test.js (REQ-IDE-002: persists the selected keyboard layout without broad settings state) -->
7. A user-selected web keyboard layout follows the user through the bounded snapshot. <!-- @impl: scripts/browser-ide-ui-state.py::capture --> <!-- @impl: scripts/browser-ide-ui-state.py::restore --> <!-- @test: host/__tests__/browser-ide-ui-state.test.js (REQ-IDE-002: persists the selected keyboard layout without broad settings state) --> <!-- @test: openvscode/claude/test/prepare-sidebar-config.test.mjs (REQ-IDE-002 AC7 + REQ-IDE-016 AC2 + REQ-IDE-040 AC2: settings preparation preserves safe UI preferences but replaces stale managed inventory settings) -->

**Constraints:**

- The selected session remains visible in the editor location for the lifetime of the page.
- Bucket-level UI state is limited to atomic, fail-closed `~/.codeflare/ide-ui-state.json`, capped at 1 MiB with only allowlisted UI values and resources.
- Bucket-level extension state is limited to atomic, fail-closed `~/.codeflare/ide-extensions.json`, capped at 64 KiB with bounded identity/version metadata, warning acknowledgement, and contributed User-scope settings.
- Managed Codeflare, Claude, and UI-continuity settings override extension-restored preferences on every launch.
- The upstream keyboard-layout status item and picker remain visible; Codeflare persists the user's selection instead of hiding or preselecting that control.

**Priority:** P2

**Dependencies:** [REQ-IDE-001](#req-ide-001-per-session-browser-ide-served-through-the-worker-proxy), [REQ-VAULT-021](vault.md#req-vault-021-bucket-stable-vault-url-and-bucket-derived-key)

**Verification:** Automated: [Route isolation](../../src/__tests__/routes/vscode-validation.test.ts), [launch lifecycle](../../host/__tests__/entrypoint-openvscode.test.js), [startup UI state](../../host/__tests__/browser-ide-ui-state.test.js), [settings preparation](../../openvscode/claude/test/prepare-sidebar-config.test.mjs), [startup filters](../../host/__tests__/entrypoint-rclone-filters.test.js), [workspace layout](../../web-ui/src/__tests__/components/Layout.test.tsx)

**Status:** Implemented

---

### REQ-IDE-003: IDE lifecycle and availability

**Intent:** The editor starts after initialization for a VS Code workspace or on explicit use for a Terminal workspace, becomes available after warm-up or a process restart, stops cleanly with its session, and remains limited to advanced sessions.

**Applies To:** User

**Acceptance Criteria:**

1. After session initialization, a VS Code workspace starts the editor without a browser request, while a Terminal workspace keeps the editor stopped until an eligible request arrives. <!-- @impl: entrypoint.sh::_openvscode_should_launch --> <!-- @impl: entrypoint.sh::complete_managed_curation_startup --> <!-- @test: host/__tests__/entrypoint-openvscode.test.js (complete_managed_curation_startup / REQ-IDE-048 AC3 (eager workspace launch)) --> <!-- @test: host/__tests__/entrypoint-openvscode.test.js (_openvscode_should_launch / REQ-IDE-003 AC1 + REQ-IDE-048 AC3 (workspace launch gate)) -->
2. Repeated initial editor requests trigger only one start request. <!-- @impl: host/src/vscode-proxy.ts::requestOpenvscodeStart --> <!-- @test: host/__tests__/openvscode-proxy.test.js (requestOpenvscodeStart / REQ-IDE-003 AC2 (lazy-start trigger, idempotent)) -->
3. While the editor starts, the browser retries automatically until it becomes ready, or gives up and reports failure. This covers both waits a tab can land in: the container becoming healthy and the editor binding inside it. <!-- @impl: host/src/vscode-proxy.ts::vscodeWarmingResponse --> <!-- @impl: src/routes/vscode.ts::warmingPage --> <!-- @test: host/__tests__/openvscode-proxy.test.js (vscodeWarmingResponse / REQ-IDE-003 AC3 (bounded warming)) --> <!-- @test: src/__tests__/routes/vscode-auth-chain.test.ts (REQ-IDE-003 AC3: an unhealthy container answers a navigable request with a refreshing HTML page) --> <!-- @test: src/__tests__/routes/vscode-auth-chain.test.ts (REQ-IDE-003 AC3: the warming page gives up instead of refreshing forever) --> <!-- @test: host/__tests__/openvscode-proxy.test.js (vscodeWarmingResponse / REQ-IDE-003 AC3 (auto-refreshing warming page, not raw JSON)) --> <!-- @test: host/__tests__/request-router.test.js (REQ-IDE-003 AC3: the browser-IDE warming clock spans reloads and resets on success) --> <!-- @test: src/__tests__/routes/vscode-auth-chain.test.ts (REQ-IDE-003 AC3: the warming page reports the real wait and carries the same start forward) --> <!-- @test: src/__tests__/routes/vscode-auth-chain.test.ts (REQ-IDE-003 AC3: a future start is rejected instead of pinning the tab on the warming page) --> <!-- @test: src/__tests__/routes/vscode-auth-chain.test.ts (REQ-IDE-003 AC3: a healthy container takes the episode start back out of the tab URL) -->
4. The editor becomes available again after an unexpected interruption. <!-- @impl: entrypoint.sh::_openvscode_supervise_loop --> <!-- @test: host/__tests__/entrypoint-openvscode.test.js (_openvscode_supervise_loop / REQ-IDE-003 AC1+AC4 (lazy no-launch, restart on exit)) -->
5. Stopping a session releases the editor before shutdown completes. <!-- @impl: entrypoint.sh::shutdown_handler --> <!-- @test: host/__tests__/entrypoint-openvscode.test.js (kill_pidfile_subtree / REQ-IDE-003 AC5 (shutdown releases the IDE port)) -->
6. The header offers the editor only for the active advanced running session. <!-- @impl: web-ui/src/components/Layout.tsx::handleVscodeOpen --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (Browser IDE button gating (REQ-IDE-001 / REQ-IDE-003)) --> <!-- @test: web-ui/src/__tests__/components/preferences-hydration.test.tsx (REQ-SESSION-014 / REQ-VAULT-033 / REQ-IDE-003: HTTP preference hydration) -->
7. A non-advanced session cannot open the editor and is not left in an automatic retry loop. <!-- @impl: host/src/vscode-proxy.ts::vscodeModeAllowed --> <!-- @impl: host/src/vscode-proxy.ts::vscodeDisabledResponse --> <!-- @test: host/__tests__/openvscode-proxy.test.js (vscodeDisabledResponse / REQ-IDE-003 (non-advanced session: clear page, no refresh loop)) -->

**Constraints:**

- Workspace persistence continues through [REQ-STOR-004](storage.md#req-stor-004-initial-sync-restores-files-on-container-start); the editor adds no sync path.
- Terminal workspaces that never open the editor incur no editor-process cost.

**Priority:** P2

**Dependencies:** [REQ-IDE-001](#req-ide-001-per-session-browser-ide-served-through-the-worker-proxy), [REQ-STOR-004](storage.md#req-stor-004-initial-sync-restores-files-on-container-start), [REQ-AGENT-004](agents.md#req-agent-004-two-session-modes-standard-and-pro)

**Verification:** Automated: [Lifecycle](../../host/__tests__/entrypoint-openvscode.test.js), [host proxy](../../host/__tests__/openvscode-proxy.test.js), [request dispatch](../../host/__tests__/request-router.test.js), [authentication chain](../../src/__tests__/routes/vscode-auth-chain.test.ts), [workspace layout](../../web-ui/src/__tests__/components/Layout.test.tsx), [preference hydration](../../web-ui/src/__tests__/components/preferences-hydration.test.tsx)

**Status:** Implemented

---

### REQ-IDE-004: Resilient editor activity transport

**Intent:** Editor input sent during connection start-up is preserved, and every message sent to the session refreshes the idle timer.

**Applies To:** User

**Acceptance Criteria:**

1. Messages sent while the editor is connecting are delivered afterward in their original order with text and binary forms preserved. <!-- @impl: host/src/vscode-proxy.ts::bridgeVscodeClientMessages --> <!-- @test: host/__tests__/openvscode-proxy.test.js (REQ-IDE-004: delivers immediate pre-open frames in order with binary flags preserved) -->
2. If retained start-up messages exceed either safety limit, the editor asks the browser to retry later and releases the pending connection resources. <!-- @impl: host/src/vscode-proxy.ts::bridgeVscodeClientMessages --> <!-- @test: host/__tests__/openvscode-proxy.test.js (bridgeVscodeClientMessages / REQ-IDE-004 (early-frame delivery and IDE activity)) -->
3. Disconnecting or failing either side stops further delivery and releases the pending connection resources. <!-- @impl: host/src/vscode-proxy.ts::bridgeVscodeClientMessages --> <!-- @test: host/__tests__/openvscode-proxy.test.js (REQ-IDE-004: releases bridge listeners when either socket closes or errors) -->
4. Every message sent from the browser editor refreshes the input timestamp used by idle shutdown. <!-- @impl: host/src/vscode-proxy.ts::bridgeVscodeClientMessages --> <!-- @impl: host/src/activity-tracker.ts::createActivityTracker --> <!-- @test: host/__tests__/openvscode-proxy.test.js (REQ-IDE-004: advances the idle policy lastInputAt for every client-to-server frame) -->

**Constraints:**

- The editor transport does not inspect message content.
- Early-message buffering preserves order and retains at most 128 messages or 8 MiB, whichever limit is reached first.

**Priority:** P1

**Dependencies:** [REQ-IDE-001](#req-ide-001-per-session-browser-ide-served-through-the-worker-proxy), [REQ-SESSION-005](session-lifecycle.md#req-session-005-input-based-idle-detection)

**Verification:** Automated: [openvscode-proxy.test.js](../../host/__tests__/openvscode-proxy.test.js)

**Status:** Implemented

---

### REQ-IDE-005: Selected native IDE agent

**Intent:** An advanced-session user gets the editor-native Pi or Claude experience selected by the session's configured terminal agent, without an unrelated login or duplicate agent surface.

**Applies To:** User

**Acceptance Criteria:**

1. IDE agent availability follows the configured primary agent. Invalid or ambiguous selections and Claude on an image without Claude Code use the empty inventory. Absent configuration defaults to Claude only on a Claude-enabled image. <!-- @impl: entrypoint.sh::_openvscode_agent_kind --> <!-- @impl: entrypoint.sh::_openvscode_extensions_dir --> <!-- @test: host/__tests__/entrypoint-openvscode.test.js (REQ-IDE-005 AC1+AC2: tab one selects only a fixed IDE agent inventory) --> <!-- @test: openvscode/agent-sidebar/test/packaging.test.ts (REQ-IDE-005 AC1: stages native Pi, official Claude, and empty unsupported inventories) -->
2. A Pi session presents Codeflare as code-server's default native Chat participant and presents no duplicate custom Pi webview. <!-- @impl: openvscode/agent-sidebar/src/extension.ts::activate --> <!-- @impl: openvscode/agent-sidebar/src/package-extension.ts::stageSidebarExtension --> <!-- @test: openvscode/agent-sidebar/test/packaging.test.ts (REQ-IDE-005 AC2 + REQ-IDE-011 AC1 + REQ-IDE-014 AC1 + REQ-IDE-019 AC1 + REQ-IDE-023 AC1: contributes native Pi panel and editor Chat) -->
3. A Claude session keeps code-server's unrelated native Chat and Copilot setup disabled. <!-- @impl: openvscode/claude/managed-settings.mjs::buildOpenVscodeSettings --> <!-- @test: openvscode/claude/test/managed-settings.test.mjs (REQ-IDE-005 AC3: Claude suppresses unrelated native Chat setup) -->
4. Pi's IDE backend lifecycle is request-lazy and persistent across normally completed panel and editor turns. <!-- @impl: openvscode/agent-sidebar/src/pi/native-chat.ts::NativePiRuntime --> <!-- @impl: openvscode/agent-sidebar/src/pi/node-rpc-backend.ts::PiRpcBackend --> <!-- @test: openvscode/agent-sidebar/test/native-chat.test.ts (REQ-IDE-005: lazy native Pi reuses one backend after settled turns) --> <!-- @test: openvscode/agent-sidebar/test/pi-session.test.ts (REQ-IDE-005: one IDE-owned Pi session reuses only its child) --> <!-- @test: openvscode/agent-sidebar/test/backend-generation.test.ts (REQ-IDE-027: a native Pi panel turn streams reasoning, bounds tool progress, and settles with its answer) -->
5. A Pi session opens Codeflare native Chat without an account-setup prompt or authorization flow. <!-- @impl: openvscode/agent-sidebar/src/extension.ts::HOST_FALLBACK_MODEL --> <!-- @impl: openvscode/agent-sidebar/src/extension.ts::HOST_VISIBLE_MODEL --> <!-- @impl: openvscode/agent-sidebar/src/extension.ts::activate --> <!-- @impl: Dockerfile::rm -rf /opt/code-server/lib/vscode/extensions/copilot --> <!-- @test: openvscode/agent-sidebar/test/activation.test.ts (REQ-IDE-005 AC5 + REQ-IDE-013 AC1 + REQ-IDE-019 AC2+AC5 + REQ-IDE-034: native Pi registers account-free panel and editor Chat) --> <!-- @manual: Use the Account-free Chat row in Browser IDE native manual acceptance. -->
6. The selected fixed inventory becomes available in the running editor. <!-- @impl: entrypoint.sh::_openvscode_extensions_dir --> <!-- @impl: scripts/ci/smoke-openvscode-sidebar-image.mjs::verifyPackagedNativeChat --> <!-- @impl: scripts/ci/smoke-openvscode-sidebar-image.mjs::verifyOfficialClaudeExtension --> <!-- @manual: Use the Selected inventory row in Browser IDE native manual acceptance. -->
7. Codeflare answers native Chat independently of the editor-selected model. <!-- @impl: openvscode/agent-sidebar/src/pi/native-chat.ts::NativePiRuntime --> <!-- @impl: openvscode/agent-sidebar/src/pi/session.ts::FIXED_PI_SPAWN_SPEC --> <!-- @test: openvscode/agent-sidebar/test/vscode-native-chat.test.ts (REQ-IDE-005 AC7: native Pi context collection ignores the host-selected model) -->

**Constraints:**

- IDE agents require advanced sessions and exact Pi or Claude selection.
- Selection does not execute or rewrite the terminal command; generic terminal-command behavior remains owned by [AD15](../../documentation/decisions/README.md#ad15-tabconfigschema-allows-arbitrary-command-strings).
- code-server and embedded Code source remain unpatched under [AD119](../../documentation/decisions/README.md#ad119-replace-openvscode-with-pinned-code-server-behind-the-existing-session-proxy); the SHA-256-verified archive's bundled GitHub Copilot extension is removed at image build.
- The local Pi compatibility model is selectable and default for panel and editor Inline Chat, requires no authorization, reports tool calling for the pinned editor filter, and fails closed if any caller attempts generation.
- VS Code Authentication is outside these integrations; Codeflare never handles generic Accounts credentials.
- The owner accepts bundling the exact unmodified official Anthropic VSIX from Open VSX despite its all-rights-reserved license notice; Codeflare neither patches nor serves the archive.
- Official Claude remains request-lazy and separate from the persistent IDE-owned Pi runtime.

**Priority:** P1

**Dependencies:** [REQ-IDE-001](#req-ide-001-per-session-browser-ide-served-through-the-worker-proxy), [REQ-IDE-002](#req-ide-002-session-isolated-ide-not-bucket-stable), [REQ-IDE-003](#req-ide-003-ide-lifecycle-and-availability), [REQ-IDE-004](#req-ide-004-resilient-editor-activity-transport), [REQ-AGENT-003](agents.md#req-agent-003-agent-cli-auto-started-in-tab-1), [REQ-OPS-003](operations.md#req-ops-003-pr-checks-run-lint-test-typecheck-and-security-audit), [REQ-OPS-020](operations.md#req-ops-020-shadow-pin-version-bump-automation)

**Verification:** Automated: [entrypoint-openvscode.test.js](../../host/__tests__/entrypoint-openvscode.test.js), [packaging.test.ts](../../openvscode/agent-sidebar/test/packaging.test.ts), [managed-settings.test.mjs](../../openvscode/claude/test/managed-settings.test.mjs), [native-chat.test.ts](../../openvscode/agent-sidebar/test/native-chat.test.ts), [pi-session.test.ts](../../openvscode/agent-sidebar/test/pi-session.test.ts), [activation.test.ts](../../openvscode/agent-sidebar/test/activation.test.ts), [vscode-native-chat.test.ts](../../openvscode/agent-sidebar/test/vscode-native-chat.test.ts); Manual: [Browser IDE native manual acceptance](../../documentation/lanes/terminal-and-ide.md#browser-ide-native-manual-acceptance)

**Status:** Implemented

---

<a id="req-ide-006-ide-conversation-context-and-credential-isolation"></a>
### REQ-IDE-006: IDE conversation and credential isolation

**Intent:** IDE conversations use approved session configuration without importing terminal conversation history or copying credentials.

**Applies To:** User

**Acceptance Criteria:**

1. The IDE Pi conversation identity comprises panel and editor Inline Chat and excludes the standalone Herdr runtime. <!-- @impl: openvscode/agent-sidebar/src/pi/native-chat.ts::NativePiRuntime --> <!-- @impl: openvscode/agent-sidebar/src/pi/session.ts::FIXED_PI_SPAWN_SPEC --> <!-- @test: openvscode/agent-sidebar/test/native-chat.test.ts (REQ-IDE-005: lazy native Pi reuses one backend after settled turns) --> <!-- @test: openvscode/agent-sidebar/test/pi-session.test.ts (REQ-IDE-005 AC4 + REQ-IDE-006 AC1+AC3: visible Pi resolution uses only the fixed no-session spawn contract) -->
2. Claude uses a dedicated temporary config tree and cannot attach to or resume the standalone Herdr runtime. <!-- @impl: openvscode/claude/prepare-sidebar-config.mjs::SIDEBAR_LINK_ALLOWLIST --> <!-- @test: openvscode/claude/test/prepare-sidebar-config.test.mjs (REQ-IDE-006 AC4: projection excludes terminal history, runtime state, and unknown entries) -->
3. Claude preparation links approved credential and configuration sources without copying their values into generated files, settings, logs, or messages. <!-- @impl: openvscode/claude/prepare-sidebar-config.mjs::prepareSidebarConfig --> <!-- @test: openvscode/claude/test/prepare-sidebar-config.test.mjs (REQ-IDE-006 AC1+AC2: projection links only allowlisted configuration and never copies secret bytes) -->

**Constraints:**

- Editor context remains bounded under [REQ-IDE-060](#req-ide-060-native-editor-context).
- The shared panel/editor Pi transcript remains separate hidden state, and replacement bootstrap uses only bounded visible history from its requesting surface.

**Priority:** P1

**Dependencies:** [REQ-IDE-005](#req-ide-005-selected-native-ide-agent), [REQ-OPS-003](operations.md#req-ops-003-pr-checks-run-lint-test-typecheck-and-security-audit)

**Verification:** Automated: [native-chat.test.ts](../../openvscode/agent-sidebar/test/native-chat.test.ts), [pi-session.test.ts](../../openvscode/agent-sidebar/test/pi-session.test.ts), [prepare-sidebar-config.test.mjs](../../openvscode/claude/test/prepare-sidebar-config.test.mjs)

**Status:** Implemented

---

### REQ-IDE-060: Native editor context

**Intent:** Native IDE requests receive relevant bounded editor context over the approved host boundary.

**Applies To:** User

**Acceptance Criteria:**

1. Every native Pi request receives bounded current editor content, selection, open workspace documents, diagnostics, and explicit native references; outside-workspace paths, symbolic-link aliases, and malformed references are excluded. <!-- @impl: openvscode/agent-sidebar/src/pi/vscode-native-chat.ts::collectNativePiPromptInput --> <!-- @impl: openvscode/agent-sidebar/src/pi/native-chat.ts::buildNativePiPrompt --> <!-- @test: openvscode/agent-sidebar/test/native-chat.test.ts (REQ-IDE-005 AC2 + REQ-IDE-006 AC1: native Pi receives bounded editor, reference, diagnostic, and chat context) --> <!-- @test: openvscode/agent-sidebar/test/vscode-native-chat.test.ts (REQ-IDE-006 AC1 + REQ-IDE-041 AC1: native host collection captures one-based panel selection and rejects a symlink escape) --> <!-- @test: openvscode/agent-sidebar/test/vscode-native-chat.test.ts (REQ-IDE-006 AC1: malformed native reference ranges are ignored at the host boundary) --> <!-- @test: openvscode/agent-sidebar/test/vscode-native-chat.test.ts (REQ-IDE-006: queued native requests capture their editor and Chat context at invocation) -->
2. Official Claude receives active-file, selection, native diff, and diagnostics integration through Anthropic's authenticated loopback-only IDE MCP server. <!-- @impl: openvscode/claude/prepare-sidebar-config.mjs::prepareOfficialClaudeIde --> <!-- @impl: openvscode/claude/managed-settings.mjs::buildOpenVscodeSettings --> <!-- @test: openvscode/claude/test/prepare-sidebar-config.test.mjs (REQ-IDE-005 AC2 + REQ-IDE-006 AC1: official Claude launch writes isolated OpenVSCode settings) --> <!-- @manual: Use the Official Claude context row in Browser IDE native manual acceptance. -->
3. Native Pi context that exceeds its budget is reduced by discarding whole units, keeping current editor state ahead of the replayed conversation, rather than by cutting the serialized context. <!-- @impl: openvscode/agent-sidebar/src/pi/native-chat.ts::buildNativePiPrompt --> <!-- @test: openvscode/agent-sidebar/test/native-chat.test.ts (REQ-IDE-006 AC6: an over-budget history replay keeps the newest turns and drops the oldest) --> <!-- @test: openvscode/agent-sidebar/test/native-chat.test.ts (REQ-IDE-006 AC6: a context over the envelope drops whole sections and stays parseable) -->

**Constraints:**

- Pi context is capped at 1 MiB and treats editor content as untrusted data.
- Anthropic's IDE MCP is limited to `127.0.0.1`, a random port, and a fresh token in the isolated mode-0700 config directory, with no Codeflare-owned relay or public listener (owner-approved exception in [AD114](../../documentation/decisions/README.md#ad114-native-pi-chat-and-the-official-claude-extension-own-editor-integration)).

**Priority:** P1

**Dependencies:** [REQ-IDE-005](#req-ide-005-selected-native-ide-agent), [REQ-IDE-006](#req-ide-006-ide-conversation-and-credential-isolation), [REQ-OPS-003](operations.md#req-ops-003-pr-checks-run-lint-test-typecheck-and-security-audit)

**Verification:** Automated: [native-chat.test.ts](../../openvscode/agent-sidebar/test/native-chat.test.ts), [vscode-native-chat.test.ts](../../openvscode/agent-sidebar/test/vscode-native-chat.test.ts), [prepare-sidebar-config.test.mjs](../../openvscode/claude/test/prepare-sidebar-config.test.mjs); Manual: [Browser IDE native manual acceptance](../../documentation/lanes/terminal-and-ide.md#browser-ide-native-manual-acceptance)

**Status:** Implemented

---

### REQ-IDE-007: IDE guarded approval

**Intent:** IDE agents in the ephemeral container execute tools without approval prompts or editor-tab churn.

**Applies To:** User

**Acceptance Criteria:**

1. Sidebar Pi tool calls execute without an approval gate. <!-- @impl: preseed/agents/pi/extensions/sidebar-approval.ts::sidebarApproval --> <!-- @test: src/__tests__/lib/pi-sidebar-approval.test.ts (REQ-IDE-007 AC1: sidebar Pi leaves built-in tools unrestricted) -->
2. Pi extension-host confirmation requests resolve approved without opening a modal or editor document. <!-- @impl: openvscode/agent-sidebar/src/pi/vscode-approval-host.ts::VsCodeApprovalHost --> <!-- @test: openvscode/agent-sidebar/test/vscode-approval-host.test.ts (REQ-IDE-007 AC2: arbitrary Pi confirmations auto-approve without UI) -->
3. Official Claude launches and restarts in `bypassPermissions` mode, allows dangerous permission skipping, and installs no managed ask rules or permission hook. <!-- @impl: openvscode/claude/managed-settings.mjs::buildManagedSettings --> <!-- @impl: openvscode/claude/managed-settings.mjs::buildOpenVscodeSettings --> <!-- @test: openvscode/claude/test/managed-settings.test.mjs (REQ-IDE-007 AC3: Claude uses unrestricted mode without permission hooks) --> <!-- @test: openvscode/claude/test/prepare-sidebar-config.test.mjs (REQ-IDE-007 AC3: official Claude restart restores unrestricted managed settings) -->

**Constraints:**

- No IDE-agent tool call is approval-gated or command-content sandboxed; tools can perform destructive or external actions.
- Container ephemerality does not undo synced workspace changes or external side effects.
- Neither integration exposes a public process-control surface.

**Priority:** P1

**Dependencies:** [REQ-IDE-005](#req-ide-005-selected-native-ide-agent), [REQ-IDE-006](#req-ide-006-ide-conversation-context-and-credential-isolation)

**Verification:** Automated: [pi-sidebar-approval.test.ts](../../src/__tests__/lib/pi-sidebar-approval.test.ts), [vscode-approval-host.test.ts](../../openvscode/agent-sidebar/test/vscode-approval-host.test.ts), [managed-settings.test.mjs](../../openvscode/claude/test/managed-settings.test.mjs), [prepare-sidebar-config.test.mjs](../../openvscode/claude/test/prepare-sidebar-config.test.mjs)

**Status:** Implemented

---

### REQ-IDE-008: IDE-agent process lifecycle

**Intent:** Manage the shared IDE-agent process across requests, cancellation, failure, editor restart and shutdown, with explicit cleanup limits.

**Applies To:** User

**Acceptance Criteria:**

1. Cancellation skips queued work and aborts a touched backend before reaping it. A blocked abort write can keep cancellation pending indefinitely before the bounded reaper is reached. <!-- @impl: openvscode/agent-sidebar/src/pi/native-chat.ts::NativePiRuntime --> <!-- @impl: openvscode/agent-sidebar/src/pi/native-chat.ts::runNativePiChat --> <!-- @impl: openvscode/agent-sidebar/src/pi/node-rpc-backend.ts::PiRpcBackend --> <!-- @test: openvscode/agent-sidebar/test/native-chat.test.ts (REQ-IDE-008: queued cancellation skips its prompt without aborting the active turn) --> <!-- @test: openvscode/agent-sidebar/test/native-chat.test.ts (REQ-IDE-008: startup cancellation after backend creation retires without a prompt) --> <!-- @test: openvscode/agent-sidebar/test/native-chat.test.ts (REQ-IDE-008: active cancellation retires the backend before replacement) --> <!-- @test: openvscode/agent-sidebar/test/backend-generation.test.ts (REQ-IDE-008 AC1: cancellation retires a backend blocked on its prompt pipe) -->
2. Extension deactivation atomically closes the IDE Pi lifecycle: the shared backend stops once and no pending or later work can spawn. <!-- @impl: openvscode/agent-sidebar/src/extension.ts::deactivate --> <!-- @impl: openvscode/agent-sidebar/src/pi/native-chat.ts::NativePiRuntime --> <!-- @impl: openvscode/agent-sidebar/src/pi/session.ts::PiSession --> <!-- @test: openvscode/agent-sidebar/test/native-chat.test.ts (REQ-IDE-008: deactivation reaps once and prevents queued or later work from spawning) --> <!-- @test: openvscode/agent-sidebar/test/pi-session.test.ts (REQ-IDE-008 AC2: Pi disposal uses bounded generation reaping when TERM is ignored) -->
3. Spawn, input, protocol, transport, or unexpected-exit failure retires and boundedly reaps the shared backend before a later request creates its replacement. <!-- @impl: openvscode/agent-sidebar/src/pi/native-chat.ts::NativePiRuntime --> <!-- @impl: openvscode/agent-sidebar/src/pi/node-rpc-backend.ts::PiRpcBackend --> <!-- @impl: openvscode/agent-sidebar/src/pi/session.ts::PiSession --> <!-- @test: openvscode/agent-sidebar/test/native-chat.test.ts (REQ-IDE-008: protocol or process failure retires the backend before replacement) --> <!-- @test: openvscode/agent-sidebar/test/native-chat.test.ts (REQ-IDE-008: an unexpected idle process exit is reaped before transparent replacement) --> <!-- @test: openvscode/agent-sidebar/test/backend-generation.test.ts (REQ-IDE-008: idle blocking UI fails closed without displaying and prevents reuse) --> <!-- @test: openvscode/agent-sidebar/test/backend-generation.test.ts (REQ-IDE-008: an unexpected idle Pi exit marks the backend unavailable for reuse) --> <!-- @test: openvscode/agent-sidebar/test/backend-generation.test.ts (REQ-IDE-008 AC3: an asynchronous Pi spawn failure cannot leave a running backend) --> <!-- @test: openvscode/agent-sidebar/test/backend-generation.test.ts (REQ-IDE-008 AC3: an asynchronous Pi stdin failure stops the backend without escaping) -->
4. Editor restart and session stop reap every process carrying the Browser IDE launch generation, including code-server extension hosts and official Claude's bundled child, before replacement or shutdown completes; nonconvergent cleanup reports failure and refuses a successor. <!-- @impl: entrypoint.sh::_openvscode_supervise_loop --> <!-- @impl: entrypoint.sh::kill_pidfile_subtree --> <!-- @impl: openvscode/agent-sidebar/src/process-generation.ts::reapSidebarGeneration --> <!-- @test: host/__tests__/entrypoint-openvscode.test.js (OpenVSCode launch generations / REQ-IDE-008 AC4) --> <!-- @test: openvscode/agent-sidebar/test/process-generation.test.ts (REQ-IDE-008 AC4: one Pi generation reaps a TERM-ignoring descendant in another process group) --> <!-- @test: host/__tests__/entrypoint-openvscode.test.js (REQ-IDE-008 AC4: refuses replacement and reports failure when generation cleanup cannot converge) -->
5. After a normally completed turn, the shared backend is retained for the next IDE request. <!-- @impl: openvscode/agent-sidebar/src/pi/native-chat.ts::NativePiRuntime --> <!-- @impl: openvscode/agent-sidebar/src/pi/node-rpc-backend.ts::PiRpcBackend --> <!-- @test: openvscode/agent-sidebar/test/native-chat.test.ts (REQ-IDE-005: lazy native Pi reuses one backend after settled turns) --> <!-- @test: openvscode/agent-sidebar/test/backend-generation.test.ts (REQ-IDE-027: a native Pi panel turn streams reasoning, bounds tool progress, and settles with its answer) -->
6. Concurrent panel and editor requests execute in strict invocation order so prompt-unscoped Pi stream events belong to only one active turn. <!-- @impl: openvscode/agent-sidebar/src/pi/native-chat.ts::NativePiRuntime --> <!-- @test: openvscode/agent-sidebar/test/native-chat.test.ts (REQ-IDE-008: concurrent native Chat requests execute in strict FIFO order) -->

**Constraints:**

- Once reached, cleanup uses bounded TERM/KILL rescans and refuses replacement while matching descendants survive; that bound does not cover a preceding blocked abort write.
- The persistent IDE-owned process generation is local to the shared session container, separate from terminal Pi, and exposes no public process-control surface.

**Priority:** P1

**Dependencies:** [REQ-IDE-003](#req-ide-003-ide-lifecycle-and-availability), [REQ-IDE-005](#req-ide-005-selected-native-ide-agent)

**Verification:** Automated: [native-chat.test.ts](../../openvscode/agent-sidebar/test/native-chat.test.ts), [backend-generation.test.ts](../../openvscode/agent-sidebar/test/backend-generation.test.ts), [pi-session.test.ts](../../openvscode/agent-sidebar/test/pi-session.test.ts), [entrypoint-openvscode.test.js](../../host/__tests__/entrypoint-openvscode.test.js), [process-generation.test.ts](../../openvscode/agent-sidebar/test/process-generation.test.ts)

**Status:** Implemented

---

### REQ-IDE-009: Frictionless workspace open for every IDE agent

**Intent:** The editor opens its session workspace without a workspace-trust prompt or an extension-recommendation prompt, for every agent kind, so the selected agent is usable immediately.

**Applies To:** User

**Acceptance Criteria:**

1. Every agent kind — Pi, Claude, and the empty selection — opens its session workspace without a workspace-trust prompt. <!-- @test: openvscode/claude/test/managed-settings.test.mjs (REQ-IDE-009: Claude settings also carry the base workspace-trust and recommendation keys) --> <!-- @impl: entrypoint.sh::_openvscode_prepare_agent --> <!-- @impl: openvscode/claude/managed-settings.mjs::buildBaseOpenVscodeSettings --> <!-- @impl: openvscode/claude/prepare-sidebar-config.mjs::prepareBaseOpenVscodeSettings --> <!-- @test: host/__tests__/entrypoint-openvscode.test.js (REQ-IDE-005 AC1 + REQ-IDE-009: every agent kind prepares IDE settings before code-server launches) --> <!-- @test: openvscode/claude/test/prepare-sidebar-config.test.mjs (REQ-IDE-009 + REQ-IDE-018: Pi settings seed writes workspace and native notification keys) -->
2. Opening the workspace shows no "install recommended extensions" prompt. <!-- @impl: openvscode/claude/managed-settings.mjs::buildBaseOpenVscodeSettings --> <!-- @test: openvscode/claude/test/managed-settings.test.mjs (REQ-IDE-009 + REQ-IDE-021 + REQ-IDE-024: base settings suppress the legacy startup editor) -->
3. A Claude session keeps its existing isolated Claude settings and also carries the base workspace-trust and recommendation settings. <!-- @impl: openvscode/claude/managed-settings.mjs::buildOpenVscodeSettings --> <!-- @test: openvscode/claude/test/managed-settings.test.mjs (REQ-IDE-009: Claude settings also carry the base workspace-trust and recommendation keys) -->
4. A settings-preparation failure fails closed and refuses the editor launch for any agent kind. <!-- @impl: entrypoint.sh::_openvscode_launch_once --> <!-- @impl: entrypoint.sh::_openvscode_prepare_agent --> <!-- @test: host/__tests__/entrypoint-openvscode.test.js (REQ-IDE-009: IDE settings preparation failure prevents code-server launch) -->

**Constraints:**

- Disabling workspace trust removes VS Code's own gate on untrusted repository input; the container is the security boundary and IDE agents already run fully unrestricted ([REQ-IDE-007](#req-ide-007-ide-guarded-approval), [AD114](../../documentation/decisions/README.md#ad114-native-pi-chat-and-the-official-claude-extension-own-editor-integration)).
- The upstream code-server artifact stays unmodified under [AD119](../../documentation/decisions/README.md#ad119-replace-openvscode-with-pinned-code-server-behind-the-existing-session-proxy).
- The seeded settings live only in the ephemeral code-server `--user-data-dir` under `/tmp` and never persist with workspace files ([REQ-IDE-002](#req-ide-002-session-isolated-ide-not-bucket-stable)).

**Priority:** P2

**Dependencies:** [REQ-IDE-002](#req-ide-002-session-isolated-ide-not-bucket-stable), [REQ-IDE-005](#req-ide-005-selected-native-ide-agent), [REQ-IDE-007](#req-ide-007-ide-guarded-approval)

**Verification:** Automated: [Managed settings](../../openvscode/claude/test/managed-settings.test.mjs), [seed preparation](../../openvscode/claude/test/prepare-sidebar-config.test.mjs), [all-kinds launch](../../host/__tests__/entrypoint-openvscode.test.js)

**Status:** Implemented

---

### REQ-IDE-010: Pinned IDE inventory compatibility

**Intent:** Every fixed IDE inventory remains compatible with the installed code-server host at the packaged-image boundary.

**Applies To:** Operator

**Acceptance Criteria:**

1. The installed Code host satisfies each extension API floor. <!-- @impl: scripts/ci/smoke-openvscode-sidebar-image.mjs::assertExtensionApiFloor --> <!-- @manual: Retain the complete-image extension API-floor evidence artifact. -->
2. Each fixed inventory activates without an unexpected extension-permission requirement. <!-- @impl: scripts/ci/smoke-openvscode-sidebar-image.mjs::verifyPackagedNativeChat --> <!-- @impl: scripts/ci/smoke-openvscode-sidebar-image.mjs::verifyOfficialClaudeExtension --> <!-- @manual: Retain the complete-image permission evidence before promotion. -->
3. Activation introduces no code-server account requirement for either fixed inventory. <!-- @impl: scripts/ci/smoke-openvscode-sidebar-image.mjs::verifyPackagedNativeChat --> <!-- @impl: scripts/ci/smoke-openvscode-sidebar-image.mjs::verifyOfficialClaudeExtension --> <!-- @manual: Retain the complete-image account evidence before promotion. -->
4. The installed Code host admits the proposals required by the Pi inventory. <!-- @impl: scripts/ci/smoke-openvscode-sidebar-image.mjs::verifyPackagedNativeChat --> <!-- @manual: Retain the complete-image proposal-admission evidence artifact. -->

**Notes:** Packaged-image checks do not establish deployed browser/native acceptance. Missing complete-image permission, account or proposal-admission observations remain unverified under [packaged-image acceptance](../../documentation/lanes/container.md#startup-and-packaged-image-record-acceptance).

**Constraints:** Activation uses the fixed [REQ-IDE-059](#req-ide-059-pinned-ide-image-inventory) inventory without changing upstream artifacts.

**Priority:** P1

**Dependencies:** [REQ-IDE-059](#req-ide-059-pinned-ide-image-inventory), [REQ-OPS-027](operations.md#req-ops-027-code-server-coupled-pin-automation)

**Verification:** Manual: [Startup and packaged image record acceptance](../../documentation/lanes/container.md#startup-and-packaged-image-record-acceptance)

**Status:** Implemented

---

### REQ-IDE-059: Pinned IDE image inventory

**Intent:** The image supplies the declared extension packages without prelaunching user agent processes.

**Applies To:** Operator

**Acceptance Criteria:**

1. The complete image contains the fixed Pi inventory and an empty unsupported inventory. The Claude inventory contains the official extension only when Claude Code is selected; otherwise it is empty. <!-- @impl: scripts/ci/smoke-openvscode-sidebar-image.mjs::main --> <!-- @impl: scripts/ci/smoke-openvscode-sidebar-image.mjs::verifyPackagedNativeChat --> <!-- @impl: scripts/ci/smoke-openvscode-sidebar-image.mjs::verifyOfficialClaudeExtension --> <!-- @test: openvscode/agent-sidebar/test/packaging.test.ts (REQ-IDE-005 AC1: stages native Pi, official Claude, and empty unsupported inventories) -->
2. The packaged Pi extension and, when included, the official Claude extension retain their pinned publisher, package, and version identities without a staged VSIX. <!-- @impl: scripts/ci/smoke-openvscode-sidebar-image.mjs::verifyPackagedNativeChat --> <!-- @impl: scripts/ci/smoke-openvscode-sidebar-image.mjs::verifyOfficialClaudeExtension --> <!-- @test: openvscode/agent-sidebar/test/packaging.test.ts (REQ-IDE-010 AC3: refuses retained VSIX and substituted publisher or version metadata) -->
3. Before first use, the complete-image process inventory contains no Pi or Claude agent process. <!-- @manual: Retain the complete-image process-laziness evidence before promotion. -->
4. When Claude is included, staging requires the pinned startup loader as the entry point and both the loader and its separate bundle as regular files. <!-- @impl: openvscode/agent-sidebar/src/package-extension.ts::validateOfficialClaudeSource --> <!-- @test: openvscode/agent-sidebar/test/packaging.test.ts (REQ-IDE-059 AC4: rejects bypassing the official Claude startup loader) --> <!-- @test: openvscode/agent-sidebar/test/packaging.test.ts (REQ-IDE-059 AC4: requires a regular Claude %s file) -->

**Constraints:**

- The exact upstream artifacts and fixed inventories remain unchanged at runtime.
- When extracting Claude, omit only the separate desktop voice installer (`extension/resources/claude-code-voice.vsix`). Any other embedded VSIX fails the build. <!-- @impl: Dockerfile::openvscode-official-claude-extension --> <!-- @test: host/__tests__/dockerfile-claude-extension.test.js (REQ-IDE-059 AC2: extract Claude without the separate desktop voice installer) --> <!-- @test: host/__tests__/dockerfile-claude-extension.test.js (REQ-IDE-059 AC2: reject any other VSIX in the Claude inventory) -->
- Agent-process laziness remains behaviorally owned by [REQ-IDE-005](#req-ide-005-selected-native-ide-agent) AC4.

**Priority:** P1

**Dependencies:** [REQ-IDE-005](#req-ide-005-selected-native-ide-agent)

**Verification:** Automated: [packaging.test.ts](../../openvscode/agent-sidebar/test/packaging.test.ts), [Claude archive extraction](../../host/__tests__/dockerfile-claude-extension.test.js); Manual: [Startup and packaged image record acceptance](../../documentation/lanes/container.md#startup-and-packaged-image-record-acceptance)

**Status:** Implemented

---

<a id="req-ide-011-review-with-pi-explorer-action"></a>
### REQ-IDE-011: File review with Codeflare

**Intent:** A Pi user can send one Explorer workspace file to Codeflare for review without entering a separate account-backed workflow.

**Applies To:** User

**Acceptance Criteria:**

1. A Pi session offers **Review with Codeflare** for an Explorer workspace file. <!-- @impl: openvscode/agent-sidebar/package.json::explorer/context --> <!-- @test: openvscode/agent-sidebar/test/packaging.test.ts (REQ-IDE-005 AC2 + REQ-IDE-011 AC1 + REQ-IDE-014 AC1 + REQ-IDE-019 AC1 + REQ-IDE-023 AC1: contributes native Pi panel and editor Chat) -->
2. The Explorer action attaches the chosen file to native Chat. <!-- @impl: openvscode/agent-sidebar/src/extension.ts::openFileReview --> <!-- @test: openvscode/agent-sidebar/test/activation.test.ts (REQ-IDE-011 AC2+AC3: explorer review attaches one file and submits Codeflare ask mode) -->
3. The Explorer action submits the request to the Codeflare native Chat participant in ask mode. <!-- @impl: openvscode/agent-sidebar/src/extension.ts::openFileReview --> <!-- @impl: scripts/ci/smoke-openvscode-sidebar-image.mjs::verifyPackagedNativeChat --> <!-- @test: openvscode/agent-sidebar/test/activation.test.ts (REQ-IDE-011 AC2+AC3: explorer review attaches one file and submits Codeflare ask mode) -->
4. Outside-workspace resources are rejected before native Chat opens. <!-- @impl: openvscode/agent-sidebar/src/pi/vscode-native-chat.ts::canonicalWorkspaceFilePath --> <!-- @test: openvscode/agent-sidebar/test/activation.test.ts (REQ-IDE-011 AC4: explorer review rejects resources outside the workspace) -->
5. Symbolic-link-alias resources are rejected before native Chat opens. <!-- @impl: openvscode/agent-sidebar/src/pi/vscode-native-chat.ts::canonicalWorkspaceFilePath --> <!-- @test: openvscode/agent-sidebar/test/activation.test.ts (REQ-IDE-011 AC5: explorer review rejects a symlink alias before opening native Chat) -->

**Constraints:**

- The action reuses the native Codeflare participant and canonical workspace boundary; it adds no comment controller, agent process, account provider, or Copilot integration.
- The review action is available only in the fixed Pi inventory.

**Priority:** P2

**Dependencies:** [REQ-IDE-005](#req-ide-005-selected-native-ide-agent), [REQ-IDE-006](#req-ide-006-ide-conversation-context-and-credential-isolation), [REQ-IDE-010](#req-ide-010-pinned-ide-inventory-compatibility)

**Verification:** Automated: [packaging.test.ts](../../openvscode/agent-sidebar/test/packaging.test.ts), [activation.test.ts](../../openvscode/agent-sidebar/test/activation.test.ts)

**Status:** Implemented

---

### REQ-IDE-012: Fixed, clean Browser IDE workspace selection

**Intent:** Public Browser IDE navigation cannot select another folder, workspace file, or empty window.

**Applies To:** User

**Acceptance Criteria:**

1. The Worker rejects every public Browser IDE workspace selector before container access for HTTP requests, including encoded and repeated forms. <!-- @impl: src/routes/vscode.ts::handleVscodeRequest --> <!-- @test: src/__tests__/routes/vscode-auth-chain.test.ts (REQ-IDE-012: rejects public workspace selectors before the container boundary) -->
2. The Worker rejects public Browser IDE workspace selectors before container access for WebSocket requests. <!-- @impl: src/routes/vscode.ts::handleVscodeRequest --> <!-- @test: src/__tests__/routes/vscode-auth-chain.test.ts (REQ-IDE-012: rejects a WebSocket workspace selector before the container boundary) -->
3. The container host independently rejects the selector set before opening an HTTP connection to code-server. <!-- @impl: host/src/vscode-proxy.ts::vscodeUpstreamRequestTarget --> <!-- @impl: host/src/request-router.ts::createRequestHandler --> <!-- @test: host/__tests__/request-router.test.js (REQ-IDE-012: rejects public workspace selectors before contacting code-server) -->
4. The container host independently rejects the selector set before opening a WebSocket connection to code-server. <!-- @impl: host/src/vscode-proxy.ts::vscodeUpstreamRequestTarget --> <!-- @impl: host/src/upgrade-dispatcher.ts::createUpgradeDispatcher --> <!-- @test: host/__tests__/browser-ide-upgrade.test.js (REQ-IDE-012: rejects public workspace selectors before opening a code-server socket) -->

**Constraints:**

- Worker and host validation remain independent defense-in-depth boundaries.
- This confines public workspace selection; it is not an operating-system sandbox.

**Priority:** P1

**Dependencies:** [REQ-IDE-001](#req-ide-001-per-session-browser-ide-served-through-the-worker-proxy)

**Verification:** Automated: [vscode-auth-chain.test.ts](../../src/__tests__/routes/vscode-auth-chain.test.ts), [request-router.test.js](../../host/__tests__/request-router.test.js), [browser-ide-upgrade.test.js](../../host/__tests__/browser-ide-upgrade.test.js)

**Status:** Implemented

---

<a id="req-ide-013-account-free-native-pi-chat"></a>
### REQ-IDE-013: Account-backed Code Review suppression

**Intent:** A Pi user sees the account-free Codeflare review path without Code OSS's unrelated account-backed Code Review action.

**Applies To:** User

**Acceptance Criteria:**

1. The Pi inventory suppresses Code OSS's account-backed **Code Review** setup action. <!-- @impl: openvscode/agent-sidebar/src/extension.ts::activate --> <!-- @impl: scripts/ci/smoke-openvscode-sidebar-image.mjs::verifyPackagedNativeChat --> <!-- @test: openvscode/agent-sidebar/test/activation.test.ts (REQ-IDE-005 AC5 + REQ-IDE-013 AC1 + REQ-IDE-019 AC2+AC5 + REQ-IDE-034: native Pi registers account-free panel and editor Chat) -->
2. Suppressing the account-backed action leaves **Review with Codeflare** available. <!-- @impl: openvscode/agent-sidebar/package.json::explorer/context --> <!-- @impl: openvscode/agent-sidebar/package.json::editor/context --> <!-- @manual: On the deployed integration image, confirm Review with Codeflare remains and Code Review is absent in three fresh Pi sessions. -->

**Constraints:**

- Generic Chat setup completion is a pinned Code OSS compatibility mechanism, not an authentication boundary.
- Native Codeflare Chat remains enabled.

**Priority:** P2

**Dependencies:** [REQ-IDE-005](#req-ide-005-selected-native-ide-agent), [REQ-IDE-011](#req-ide-011-file-review-with-codeflare), [REQ-IDE-014](#req-ide-014-active-editor-review-with-codeflare)

**Verification:** Automated: [activation.test.ts](../../openvscode/agent-sidebar/test/activation.test.ts); Manual: [Fresh Pi review-menu check](browser-ide.md#req-ide-013-account-backed-code-review-suppression)

**Status:** Implemented

---

<a id="req-ide-014-editor-context-native-chat-review"></a>
<a id="req-ide-014-review-with-pi-editor-context-action"></a>
### REQ-IDE-014: Active-editor review with Codeflare

**Intent:** A Pi user can send the active workspace file to Codeflare from the editor context menu.

**Applies To:** User

**Acceptance Criteria:**

1. A Pi session offers **Review with Codeflare** in the active file editor's context menu. <!-- @impl: openvscode/agent-sidebar/package.json::editor/context --> <!-- @test: openvscode/agent-sidebar/test/packaging.test.ts (REQ-IDE-005 AC2 + REQ-IDE-011 AC1 + REQ-IDE-014 AC1 + REQ-IDE-019 AC1 + REQ-IDE-023 AC1: contributes native Pi panel and editor Chat) -->
2. An absent or malformed command resource falls back to the active file. <!-- @impl: openvscode/agent-sidebar/src/extension.ts::openFileReview --> <!-- @test: openvscode/agent-sidebar/test/activation.test.ts (REQ-IDE-014 AC2: editor review ignores a malformed command argument and uses the active file) -->
3. The editor action attaches the active file to native Chat. <!-- @impl: openvscode/agent-sidebar/src/extension.ts::openFileReview --> <!-- @test: openvscode/agent-sidebar/test/activation.test.ts (REQ-IDE-014 AC3+AC4: editor review attaches the active file and submits Codeflare ask mode) -->
4. The editor action submits the request to the Codeflare native Chat participant in ask mode. <!-- @impl: openvscode/agent-sidebar/src/extension.ts::openFileReview --> <!-- @test: openvscode/agent-sidebar/test/activation.test.ts (REQ-IDE-014 AC3+AC4: editor review attaches the active file and submits Codeflare ask mode) -->

**Constraints:**

- Canonical workspace validation remains owned by [REQ-IDE-011](#req-ide-011-file-review-with-codeflare) AC4-AC5.
- The review action is available only in the fixed Pi inventory.

**Priority:** P2

**Dependencies:** [REQ-IDE-005](#req-ide-005-selected-native-ide-agent), [REQ-IDE-011](#req-ide-011-file-review-with-codeflare)

**Verification:** Automated: [packaging.test.ts](../../openvscode/agent-sidebar/test/packaging.test.ts), [activation.test.ts](../../openvscode/agent-sidebar/test/activation.test.ts)

**Status:** Implemented

---

<a id="req-ide-015-fixed-workspace-projection-and-clean-browser-ide-url"></a>
### REQ-IDE-015: Clean Browser IDE URL and private workspace selection

**Intent:** The Browser IDE selects the fixed session workspace privately without exposing or accepting workspace selectors in the browser URL.

**Applies To:** User

**Acceptance Criteria:**

1. Only private root navigation selects the fixed session workspace. <!-- @impl: host/src/vscode-proxy.ts::vscodeUpstreamRequestTarget --> <!-- @test: host/__tests__/openvscode-proxy.test.js (vscodeUpstreamRequestTarget / REQ-IDE-015 (fixed clean workspace navigation)) --> <!-- @test: host/__tests__/request-router.test.js (REQ-IDE-015 AC1+AC2: keeps the browser URL clean while selecting the fixed loopback workspace) -->
2. Non-root protocol and asset requests preserve unrelated query parameters. <!-- @impl: host/src/vscode-proxy.ts::vscodeUpstreamRequestTarget --> <!-- @test: host/__tests__/openvscode-proxy.test.js (vscodeUpstreamRequestTarget / REQ-IDE-015 (fixed clean workspace navigation)) --> <!-- @test: host/__tests__/request-router.test.js (REQ-IDE-015 AC1+AC2: keeps the browser URL clean while selecting the fixed loopback workspace) -->
3. Root-relative editor redirects remain under the authenticated session route. <!-- @impl: host/src/vscode-proxy.ts::rewriteVscodeLocation --> <!-- @impl: host/src/request-router.ts::rewriteVscodeResponseHeaders --> <!-- @test: host/__tests__/openvscode-proxy.test.js (vscodeUpstreamRequestTarget / REQ-IDE-015 (fixed clean workspace navigation)) -->
4. Workspace selectors are removed from root-relative redirects. Absolute, scheme-relative and query-relative redirect forms are not rewritten. <!-- @impl: host/src/vscode-proxy.ts::rewriteVscodeLocation --> <!-- @impl: host/src/request-router.ts::rewriteVscodeResponseHeaders --> <!-- @test: host/__tests__/openvscode-proxy.test.js (vscodeUpstreamRequestTarget / REQ-IDE-015 (fixed clean workspace navigation)) -->

**Constraints:**

- Initial IDE navigation confinement is not an operating-system sandbox; terminals, trusted extensions, and agents retain their existing container filesystem access.
- Initial workspace selection requires no public query. Redirect forms outside the root-relative rewrite are not guaranteed to hide the fixed workspace path.

**Priority:** P1

**Dependencies:** [REQ-IDE-001](#req-ide-001-per-session-browser-ide-served-through-the-worker-proxy), [REQ-IDE-002](#req-ide-002-session-isolated-ide-not-bucket-stable), [REQ-IDE-012](#req-ide-012-fixed-clean-browser-ide-workspace-selection)

**Verification:** Automated: [openvscode-proxy.test.js](../../host/__tests__/openvscode-proxy.test.js), [request-router.test.js](../../host/__tests__/request-router.test.js)

**Status:** Implemented

---

<a id="req-ide-016-ui-state-capture-and-restore-ordering"></a>
### REQ-IDE-016: Bounded IDE-state capture and restore ordering

**Intent:** Browser IDE restores safe UI preferences and user-extension intent in a fresh session without delaying editor launch.

**Applies To:** User

**Acceptance Criteria:**

1. UI restore creates fresh storage before managed settings are reapplied. <!-- @impl: entrypoint.sh::_openvscode_launch_once --> <!-- @impl: openvscode/claude/prepare-sidebar-config.mjs::writeOpenVscodeUserSettings --> <!-- @test: host/__tests__/entrypoint-openvscode.test.js (REQ-IDE-016 AC2: restores safe UI state before managed settings and code-server launch) --> <!-- @test: openvscode/claude/test/prepare-sidebar-config.test.mjs (REQ-IDE-002 AC7 + REQ-IDE-016 AC2 + REQ-IDE-040 AC2: settings preparation preserves safe UI preferences but replaces stale managed inventory settings) -->
2. User-extension restore starts after the workbench opens and never delays code-server launch. <!-- @test: openvscode/agent-sidebar/test/welcome-extension.test.ts (REQ-IDE-042 AC2 + REQ-IDE-045 AC2: company reconciliation stays lazy and cannot delay the ready workbench) --> <!-- @impl: openvscode/agent-sidebar/src/welcome-extension.ts::activate --> <!-- @impl: openvscode/agent-sidebar/src/extension-persistence.ts::restoreExtensionManifest --> <!-- @test: openvscode/agent-sidebar/test/welcome-extension.test.ts (REQ-IDE-016 AC3: welcome activation starts lazy extension persistence) --> <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-016 AC3 + REQ-IDE-037 AC1+AC3+AC4: restores exact versions, falls back once, and preserves failures) -->

**Constraints:**

- Restore uses only the two bounded manifests defined by [REQ-IDE-002](#req-ide-002-session-isolated-ide-not-bucket-stable).
- Managed Codeflare, Claude, and UI-continuity settings remain authoritative after restore.
- Gallery availability never gates code-server startup.

**Priority:** P1

**Dependencies:** [REQ-IDE-002](#req-ide-002-session-isolated-ide-not-bucket-stable), [REQ-IDE-003](#req-ide-003-ide-lifecycle-and-availability)

**Verification:** Automated: [entrypoint-openvscode.test.js](../../host/__tests__/entrypoint-openvscode.test.js), [prepare-sidebar-config.test.mjs](../../openvscode/claude/test/prepare-sidebar-config.test.mjs), [welcome-extension.test.ts](../../openvscode/agent-sidebar/test/welcome-extension.test.ts), [extension-persistence.test.ts](../../openvscode/agent-sidebar/test/extension-persistence.test.ts)

**Status:** Implemented

---

### REQ-IDE-057: Browser IDE state capture at editor exit

**Intent:** Exiting an editor generation preserves bounded UI and user-extension intent without persisting live runtime storage.

**Applies To:** User

**Acceptance Criteria:**

1. UI snapshot capture starts only after the editor generation is reaped. <!-- @impl: entrypoint.sh::_openvscode_supervise_loop --> <!-- @test: host/__tests__/entrypoint-openvscode.test.js (REQ-IDE-016 AC1: captures UI state only after the code-server generation exits) -->
2. One capture after editor reap includes installs and uninstalls made before the in-session debounce window expires. <!-- @test: host/__tests__/entrypoint-openvscode.test.js (REQ-IDE-057 AC2: reap persists an install and uninstall before any in-session capture) --> <!-- @impl: openvscode/agent-sidebar/src/extension-persistence.ts::activateExtensionPersistence --> <!-- @impl: scripts/browser-ide-extensions.py::capture --> <!-- @impl: entrypoint.sh::_openvscode_capture_extensions --> <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-016 AC4: extension-host changes debounce one capture) --> <!-- @test: host/__tests__/entrypoint-openvscode.test.js (REQ-IDE-016 AC4: captures the extension registry exactly once after a generation exits) --> <!-- @test: host/__tests__/browser-ide-extensions.test.js (REQ-IDE-016 AC4 + REQ-IDE-036 AC1+AC2+AC3+AC4+AC5+AC6: captures bounded extension registry without settings loss) -->

**Constraints:** Capture uses only the two bounded manifests in [REQ-IDE-002](#req-ide-002-session-isolated-ide-not-bucket-stable); extension intent follows [REQ-IDE-062](#req-ide-062-user-extension-intent-capture).

**Priority:** P1

**Dependencies:** [REQ-IDE-002](#req-ide-002-session-isolated-ide-not-bucket-stable), [REQ-IDE-003](#req-ide-003-ide-lifecycle-and-availability)

**Verification:** Automated: [entrypoint-openvscode.test.js](../../host/__tests__/entrypoint-openvscode.test.js), [extension-persistence.test.ts](../../openvscode/agent-sidebar/test/extension-persistence.test.ts), [browser-ide-extensions.test.js](../../host/__tests__/browser-ide-extensions.test.js)

**Status:** Implemented

---

<a id="req-ide-017-unsupported-ide-inventory-runtime-metadata"></a>
### REQ-IDE-017: Unsupported IDE base-inventory isolation

**Intent:** Selecting an unsupported terminal agent exposes no Codeflare-managed IDE agent while still permitting the user's agent-independent extension manifest.

**Applies To:** Operator

**Acceptance Criteria:**

1. The packaged unsupported base inventory contains no extension. <!-- @impl: scripts/ci/smoke-openvscode-sidebar-image.mjs::verifyUnsupportedInventory --> <!-- @test: host/__tests__/unsupported-ide-inventory.test.js (REQ-IDE-017 AC1: unsupported inventory remains extension-free after initialization) -->
2. Any extension visible in an unsupported-agent session comes only from the writable user layer and never changes the empty packaged base inventory. <!-- @impl: entrypoint.sh::_openvscode_launch_once --> <!-- @impl: openvscode/agent-sidebar/src/extension-persistence.ts::restoreExtensionManifest --> <!-- @test: host/__tests__/entrypoint-openvscode.test.js (REQ-IDE-017 AC2: seeds immutable base extensions into a writable session layer) -->

**Constraints:**

- The packaged unsupported directory remains empty; code-server registry metadata and user-extension directories live only in the writable per-session layer.
- User extensions do not become Codeflare-managed agents and remain subject to [REQ-IDE-036](#req-ide-036-persistent-user-managed-extensions).

**Priority:** P1

**Dependencies:** [REQ-IDE-005](#req-ide-005-selected-native-ide-agent), [REQ-IDE-010](#req-ide-010-pinned-ide-inventory-compatibility), [REQ-IDE-036](#req-ide-036-persistent-user-managed-extensions)

**Verification:** Automated: [unsupported-ide-inventory.test.js](../../host/__tests__/unsupported-ide-inventory.test.js), [entrypoint-openvscode.test.js](../../host/__tests__/entrypoint-openvscode.test.js)

**Status:** Implemented

---

### REQ-IDE-018: Native Pi Chat browser notifications

**Intent:** Pi native Chat uses the pinned Code OSS browser-notification lifecycle for completed responses and native confirmations instead of a Codeflare-owned duplicate event path.

**Applies To:** User

**Acceptance Criteria:**

1. The Pi inventory enables Code OSS OS notifications for received responses and confirmations when the editor window is not focused. <!-- @impl: openvscode/claude/managed-settings.mjs::buildPiOpenVscodeSettings --> <!-- @impl: openvscode/claude/prepare-sidebar-config.mjs::prepareBaseOpenVscodeSettings --> <!-- @test: openvscode/claude/test/managed-settings.test.mjs (REQ-IDE-018 + REQ-IDE-019 AC6 + REQ-IDE-021 AC1 + REQ-IDE-033: Pi settings keep Inline edits in the invoking editor) --> <!-- @manual: Use the Pi notifications row in Browser IDE native manual acceptance. -->
2. The unsupported inventory retains its existing disabled native Chat behavior. <!-- @impl: openvscode/claude/managed-settings.mjs::buildUnsupportedOpenVscodeSettings --> <!-- @test: openvscode/claude/test/managed-settings.test.mjs (REQ-IDE-005: unsupported inventory suppresses native Chat and Copilot setup) -->
3. The Claude inventory retains its existing suppression of unrelated native Chat setup. <!-- @impl: openvscode/claude/managed-settings.mjs::buildOpenVscodeSettings --> <!-- @test: openvscode/claude/test/managed-settings.test.mjs (REQ-IDE-005 AC3: Claude suppresses unrelated native Chat setup) -->
4. The Claude inventory presents the official upstream panel's in-product notification behavior. <!-- @impl: openvscode/agent-sidebar/src/package-extension.ts::stageSidebarExtension --> <!-- @manual: Use the Claude notifications row in Browser IDE native manual acceptance. -->
5. The packaged official Claude extension remains unmodified. <!-- @impl: openvscode/agent-sidebar/src/package-extension.ts::stageSidebarExtension --> <!-- @impl: scripts/ci/smoke-openvscode-sidebar-image.mjs::verifyOfficialClaudeExtension --> <!-- @test: openvscode/agent-sidebar/test/packaging.test.ts (REQ-IDE-005 AC1: stages native Pi, official Claude, and empty unsupported inventories) -->

**Constraints:**

- Code OSS owns permission requests, focus policy, notification lifetime, and click-to-focus behavior for native Chat.
- The terminal OSC bridge under [REQ-TERM-023](terminal.md#req-term-023-away-only-agent-notification-delivery) does not duplicate Pi native Chat events.
- The official Claude package remains checksum-pinned during the image build; no extension patch, DOM observer, or private relay is introduced.

**Priority:** P1

**Dependencies:** [REQ-IDE-005](#req-ide-005-selected-native-ide-agent), [REQ-TERM-023](terminal.md#req-term-023-away-only-agent-notification-delivery)

**Verification:** Automated: [managed-settings.test.mjs](../../openvscode/claude/test/managed-settings.test.mjs), [packaging.test.ts](../../openvscode/agent-sidebar/test/packaging.test.ts); Manual: [Browser IDE native manual acceptance](../../documentation/lanes/terminal-and-ide.md#browser-ide-native-manual-acceptance)

**Status:** Implemented


---

### REQ-IDE-019: Codeflare eligibility in editor Inline Chat

**Intent:** A Pi-selected advanced session exposes Codeflare as the account-free default in panel and editor Inline Chat.

**Applies To:** User

**Acceptance Criteria:**

1. The same Codeflare participant is available in panel and editor Inline Chat. <!-- @impl: openvscode/agent-sidebar/package.json::chatParticipants --> <!-- @test: openvscode/agent-sidebar/test/packaging.test.ts (REQ-IDE-005 AC2 + REQ-IDE-011 AC1 + REQ-IDE-014 AC1 + REQ-IDE-019 AC1 + REQ-IDE-023 AC1: contributes native Pi panel and editor Chat) -->
2. From initial workbench readiness, editor Inline Chat lists **Codeflare** as a selectable default model from Codeflare's own provider without a GitHub Copilot login. <!-- @impl: openvscode/agent-sidebar/package.json::activationEvents --> <!-- @impl: openvscode/agent-sidebar/src/extension.ts::HOST_VISIBLE_MODEL --> <!-- @test: openvscode/agent-sidebar/test/activation.test.ts (REQ-IDE-005 AC5 + REQ-IDE-013 AC1 + REQ-IDE-019 AC2+AC5 + REQ-IDE-034: native Pi registers account-free panel and editor Chat) --> <!-- @manual: Use the Inline eligibility row in Browser IDE native manual acceptance. -->
3. Selected-code editor refactoring invokes Codeflare without a GitHub Copilot login. <!-- @impl: openvscode/agent-sidebar/package.json::chatParticipants --> <!-- @manual: Use the Selected-code refactoring row in Browser IDE native manual acceptance. -->
4. Empty-selection editor generation invokes Codeflare without a GitHub Copilot login. <!-- @impl: openvscode/agent-sidebar/package.json::chatParticipants --> <!-- @manual: Use the Empty-selection generation row in Browser IDE native manual acceptance. -->
5. Codeflare requests no model authorization. <!-- @impl: openvscode/agent-sidebar/src/extension.ts::HOST_FALLBACK_MODEL --> <!-- @impl: openvscode/agent-sidebar/src/extension.ts::HOST_VISIBLE_MODEL --> <!-- @test: openvscode/agent-sidebar/test/activation.test.ts (REQ-IDE-005 AC5 + REQ-IDE-013 AC1 + REQ-IDE-019 AC2+AC5 + REQ-IDE-034: native Pi registers account-free panel and editor Chat) -->
6. Each Codeflare custom agent appears once in Code OSS's Agent selector. <!-- @impl: openvscode/claude/managed-settings.mjs::buildPiOpenVscodeSettings --> <!-- @test: openvscode/claude/test/managed-settings.test.mjs (REQ-IDE-018 + REQ-IDE-019 AC6 + REQ-IDE-021 AC1 + REQ-IDE-033: Pi settings keep Inline edits in the invoking editor) --> <!-- @manual: Use the Agent selector row in Browser IDE native manual acceptance. -->

**Constraints:**

- The Pi package enables `chatParticipantAdditions`, `chatParticipantPrivate`, `chatProvider`, and `defaultChatParticipant` for panel/editor locations.
- The hidden, non-selectable `copilot` fallback preserves the pinned extension host's absent-request-model lookup; it is panel-default only and has no tool-calling capability.
- The `codeflare` vendor keeps the selectable model outside Copilot setup; tool-calling metadata is host eligibility, not inference.
- Pi settings disable the duplicate `~/.claude/agents` source while retaining Code OSS discovery from `~/.copilot/agents` and Pi discovery from `~/.pi/agent/agents`.
- Both compatibility providers remain fail-closed if any caller attempts generation.
- Codeflare does not patch code-server or Code OSS, so the host's generic **Refactor...** action and editor Inline Chat area remain upstream-owned.

**Priority:** P1

**Dependencies:** [REQ-IDE-005](#req-ide-005-selected-native-ide-agent), [REQ-IDE-013](#req-ide-013-account-free-native-pi-chat), [REQ-IDE-014](#req-ide-014-editor-context-native-chat-review)

**Verification:** Automated: [packaging.test.ts](../../openvscode/agent-sidebar/test/packaging.test.ts), [activation.test.ts](../../openvscode/agent-sidebar/test/activation.test.ts), [managed-settings.test.mjs](../../openvscode/claude/test/managed-settings.test.mjs); Manual: [Browser IDE native manual acceptance](../../documentation/lanes/terminal-and-ide.md#browser-ide-native-manual-acceptance)

**Status:** Implemented

---

### REQ-IDE-020: Native Pi editor proposal execution

**Intent:** Editor-originated requests become host-owned native Inline Chat edit transactions without panel handoff or direct Pi filesystem mutation.

**Applies To:** User

**Acceptance Criteria:**

1. Editor requests capture the invoking host document's unsaved content, selection, diagnostics, explicit references, and bounded recent history while excluding invalid and out-of-workspace resources. <!-- @test: openvscode/agent-sidebar/test/activation.test.ts (REQ-IDE-020 + REQ-IDE-026 + REQ-IDE-029 + REQ-IDE-033 + REQ-IDE-034: inline edits stay bound to the invoking host document) --> <!-- @impl: openvscode/agent-sidebar/src/pi/vscode-native-chat.ts::collectNativePiPromptInput --> <!-- @test: openvscode/agent-sidebar/test/vscode-native-chat.test.ts (REQ-IDE-006 AC1 + REQ-IDE-041 AC1: native host collection captures one-based panel selection and rejects a symlink escape) --> <!-- @test: openvscode/agent-sidebar/test/vscode-native-chat.test.ts (REQ-IDE-006 AC1: malformed native reference ranges are ignored at the host boundary) --> <!-- @test: openvscode/agent-sidebar/test/vscode-native-chat.test.ts (REQ-IDE-006: queued native requests capture their editor and Chat context at invocation) -->
2. An editor request invokes the local Pi runtime directly without compatibility-provider generation or panel handoff. <!-- @impl: openvscode/agent-sidebar/src/extension.ts::activate --> <!-- @impl: openvscode/agent-sidebar/src/pi/native-chat.ts::runNativePiChat --> <!-- @test: openvscode/agent-sidebar/test/activation.test.ts (REQ-IDE-020 + REQ-IDE-026 + REQ-IDE-029 + REQ-IDE-033 + REQ-IDE-034: inline edits stay bound to the invoking host document) -->
3. A valid proposal emits native text edits for the captured document. <!-- @impl: openvscode/agent-sidebar/src/extension.ts::activate --> <!-- @test: openvscode/agent-sidebar/test/activation.test.ts (REQ-IDE-020 + REQ-IDE-026 + REQ-IDE-029 + REQ-IDE-033 + REQ-IDE-034: inline edits stay bound to the invoking host document) -->
4. The host emits the native edit-completion marker after those edits. <!-- @impl: openvscode/agent-sidebar/src/extension.ts::activate --> <!-- @test: openvscode/agent-sidebar/test/activation.test.ts (REQ-IDE-020 + REQ-IDE-026 + REQ-IDE-029 + REQ-IDE-033 + REQ-IDE-034: inline edits stay bound to the invoking host document) -->
5. The rendered native transaction offers **Keep** for the proposed edits. <!-- @manual: Use the Native Keep row in Browser IDE native manual acceptance. -->
6. Reject or Undo restores the document through the native Inline Chat transaction. <!-- @manual: Use the Native rejection and Undo row in Browser IDE native manual acceptance. -->

**Constraints:**

- Codeflare neither patches Code OSS nor replays already-applied filesystem changes as host edits.
- Pi never writes the target document during an editor proposal turn.

**Priority:** P1

**Dependencies:** [REQ-IDE-060](#req-ide-060-native-editor-context), [REQ-IDE-019](#req-ide-019-codeflare-eligibility-in-editor-inline-chat), [REQ-IDE-025](#req-ide-025-shared-ide-pi-surface-isolation), [REQ-IDE-026](#req-ide-026-native-inline-chat-edit-validation)

**Verification:** Automated: [vscode-native-chat.test.ts](../../openvscode/agent-sidebar/test/vscode-native-chat.test.ts), [activation.test.ts](../../openvscode/agent-sidebar/test/activation.test.ts); Manual: [Browser IDE native manual acceptance](../../documentation/lanes/terminal-and-ide.md#browser-ide-native-manual-acceptance)

**Status:** Implemented

---

### REQ-IDE-021: Account-free Browser IDE chrome

**Intent:** Browser IDE sessions omit Code OSS's Copilot status, Chat title-bar sign-in, and left-side Accounts chrome while retaining Codeflare Chat and independent agent credentials.

**Applies To:** User

**Acceptance Criteria:**

1. Pi sessions hide unrelated built-in AI setup. <!-- @impl: openvscode/agent-sidebar/src/extension.ts::activate --> <!-- @impl: openvscode/claude/managed-settings.mjs::buildPiOpenVscodeSettings --> <!-- @test: openvscode/agent-sidebar/test/activation.test.ts (REQ-IDE-005 AC5 + REQ-IDE-013 AC1 + REQ-IDE-019 AC2+AC5 + REQ-IDE-034: native Pi registers account-free panel and editor Chat) --> <!-- @test: openvscode/claude/test/managed-settings.test.mjs (REQ-IDE-018 + REQ-IDE-019 AC6 + REQ-IDE-021 AC1 + REQ-IDE-033: Pi settings keep Inline edits in the invoking editor) --> <!-- @manual: Use the Account-free chrome row in Browser IDE native manual acceptance. -->
2. Pi sessions retain account-free Codeflare models. <!-- @impl: openvscode/agent-sidebar/src/extension.ts::activate --> <!-- @test: openvscode/agent-sidebar/test/activation.test.ts (REQ-IDE-005 AC5 + REQ-IDE-013 AC1 + REQ-IDE-019 AC2+AC5 + REQ-IDE-034: native Pi registers account-free panel and editor Chat) -->
3. Preparation preserves existing unrelated profile values and hidden status entries. <!-- @impl: openvscode/claude/prepare-sidebar-config.mjs::writeOpenVscodeProfileState --> <!-- @test: openvscode/claude/test/prepare-sidebar-config.test.mjs (REQ-IDE-021: every prepared inventory preserves status entries and hides Accounts chrome) -->
4. Pi, Claude, and unsupported inventories configure the left-side Accounts control as hidden. <!-- @impl: openvscode/claude/prepare-sidebar-config.mjs::writeOpenVscodeProfileState --> <!-- @test: openvscode/claude/test/prepare-sidebar-config.test.mjs (REQ-IDE-021: every prepared inventory preserves status entries and hides Accounts chrome) --> <!-- @manual: Use the Account-free chrome row in Browser IDE native manual acceptance. -->
5. Pi, Claude, and unsupported inventories omit Code OSS's Chat title-bar sign-in affordance. <!-- @impl: openvscode/claude/managed-settings.mjs::buildBaseOpenVscodeSettings --> <!-- @test: openvscode/claude/test/managed-settings.test.mjs (REQ-IDE-009 + REQ-IDE-021 + REQ-IDE-024: base settings suppress the legacy startup editor) --> <!-- @test: openvscode/claude/test/prepare-sidebar-config.test.mjs (REQ-IDE-002 AC7 + REQ-IDE-016 AC2 + REQ-IDE-040 AC2: settings preparation preserves safe UI preferences but replaces stale managed inventory settings) --> <!-- @manual: Use the Account-free chrome row in Browser IDE native manual acceptance. -->

**Constraints:**

- Server-side `User/State/storage.json` does not own Code OSS status-entry visibility.
- The upstream artifact, Docker pin, and Bump Shadow Pins workflow remain unchanged; authentication APIs, credentials, unrelated status entries, and UI-snapshot contents remain outside these bounded context, profile, and User-setting mutations.

**Priority:** P1

**Dependencies:** [REQ-IDE-005](#req-ide-005-selected-native-ide-agent), [REQ-IDE-010](#req-ide-010-pinned-ide-inventory-compatibility), [REQ-IDE-019](#req-ide-019-codeflare-eligibility-in-editor-inline-chat)

**Verification:** Automated: [activation.test.ts](../../openvscode/agent-sidebar/test/activation.test.ts), [managed-settings.test.mjs](../../openvscode/claude/test/managed-settings.test.mjs), [prepare-sidebar-config.test.mjs](../../openvscode/claude/test/prepare-sidebar-config.test.mjs); Manual: [Browser IDE native manual acceptance](../../documentation/lanes/terminal-and-ide.md#browser-ide-native-manual-acceptance)

**Status:** Implemented

---

### REQ-IDE-022: Native Pi blocking UI protocol

**Intent:** Native Pi questions complete through bounded editor dialogs without leaving the active shared-backend turn blocked or approving unsupported requests.

**Applies To:** User

**Acceptance Criteria:**

1. Select requests present only their bounded options and return the selected value to the matching Pi request. <!-- @impl: openvscode/agent-sidebar/src/pi/approval-bridge.ts::ApprovalBridge --> <!-- @impl: openvscode/agent-sidebar/src/pi/vscode-approval-host.ts::VsCodeApprovalHost --> <!-- @test: openvscode/agent-sidebar/test/approval-bridge.test.ts (REQ-IDE-022: Pi RPC select and input dialogs return correlated values) --> <!-- @test: openvscode/agent-sidebar/test/vscode-approval-host.test.ts (REQ-IDE-022: Pi RPC select and input use bounded native VS Code dialogs) -->
2. Input requests present a bounded native input dialog and return its value to the matching Pi request. <!-- @impl: openvscode/agent-sidebar/src/pi/approval-bridge.ts::ApprovalBridge --> <!-- @impl: openvscode/agent-sidebar/src/pi/vscode-approval-host.ts::VsCodeApprovalHost --> <!-- @test: openvscode/agent-sidebar/test/approval-bridge.test.ts (REQ-IDE-022: Pi RPC select and input dialogs return correlated values) --> <!-- @test: openvscode/agent-sidebar/test/vscode-approval-host.test.ts (REQ-IDE-022: Pi RPC select and input use bounded native VS Code dialogs) -->
3. Dialog dismissal returns cancellation to the matching Pi request. <!-- @impl: openvscode/agent-sidebar/src/pi/approval-bridge.ts::ApprovalBridge --> <!-- @test: openvscode/agent-sidebar/test/approval-bridge.test.ts (REQ-IDE-022: Pi RPC dialog dismissal returns a correlated cancellation) -->
4. A bounded Pi timeout closes the dialog, returns cancellation, and allows the active turn to continue. <!-- @impl: openvscode/agent-sidebar/src/pi/approval-bridge.ts::ApprovalBridge --> <!-- @impl: openvscode/agent-sidebar/src/pi/vscode-approval-host.ts::VsCodeApprovalHost --> <!-- @test: openvscode/agent-sidebar/test/approval-bridge.test.ts (REQ-IDE-022: Pi RPC dialog timeout returns a correlated cancellation) --> <!-- @test: openvscode/agent-sidebar/test/backend-generation.test.ts (REQ-IDE-022: a timed-out Pi RPC dialog writes cancellation and the active turn continues) -->
5. Request cancellation closes an active native dialog and returns a correlated cancellation response. <!-- @impl: openvscode/agent-sidebar/src/pi/vscode-approval-host.ts::VsCodeApprovalHost --> <!-- @test: openvscode/agent-sidebar/test/vscode-approval-host.test.ts (REQ-IDE-022: cancelling active Pi dialogs closes them with correlated responses) -->
6. Malformed, editor, and unknown blocking UI requests stop the shared backend generation without approval or silent fallback. <!-- @impl: openvscode/agent-sidebar/src/pi/approval-bridge.ts::ApprovalBridge --> <!-- @impl: openvscode/agent-sidebar/src/pi/node-rpc-backend.ts::PiRpcBackend --> <!-- @test: openvscode/agent-sidebar/test/approval-bridge.test.ts (REQ-IDE-022: Pi approval bridge rejects malformed or unsupported UI requests) --> <!-- @test: openvscode/agent-sidebar/test/backend-generation.test.ts (REQ-IDE-022: an unknown blocking Pi UI request fails and stops the active generation) -->

**Constraints:**

- Manifest-backed `confirm` remains unchanged; no multiline `editor` substitute or unknown-method approval is introduced, and dialog fields and timeouts remain bounded at the RPC boundary.
- Strict FIFO execution permits only the active shared-process turn to own a blocking dialog; queued cancellation cannot close that active turn's UI.

**Priority:** P1

**Dependencies:** [REQ-IDE-007](#req-ide-007-ide-guarded-approval), [REQ-IDE-008](#req-ide-008-ide-agent-process-lifecycle), [REQ-IDE-020](#req-ide-020-native-pi-editor-proposal-execution)

**Verification:** Automated: [approval-bridge.test.ts](../../openvscode/agent-sidebar/test/approval-bridge.test.ts), [vscode-approval-host.test.ts](../../openvscode/agent-sidebar/test/vscode-approval-host.test.ts), [backend-generation.test.ts](../../openvscode/agent-sidebar/test/backend-generation.test.ts)

**Status:** Implemented

---

### REQ-IDE-023: Browser IDE inventory compatibility preservation

**Intent:** Native Pi editor eligibility does not regress the independently packaged Browser IDE entry surfaces.

**Applies To:** User

**Acceptance Criteria:**

1. The Pi inventory contributes Codeflare to panel Chat. <!-- @impl: openvscode/agent-sidebar/package.json::chatParticipants --> <!-- @test: openvscode/agent-sidebar/test/packaging.test.ts (REQ-IDE-005 AC2 + REQ-IDE-011 AC1 + REQ-IDE-014 AC1 + REQ-IDE-019 AC1 + REQ-IDE-023 AC1: contributes native Pi panel and editor Chat) -->
2. The Pi inventory contributes **Review with Codeflare** to the editor context menu. <!-- @impl: openvscode/agent-sidebar/package.json::editor/context --> <!-- @test: openvscode/agent-sidebar/test/packaging.test.ts (REQ-IDE-005 AC2 + REQ-IDE-011 AC1 + REQ-IDE-014 AC1 + REQ-IDE-019 AC1 + REQ-IDE-023 AC1: contributes native Pi panel and editor Chat) -->
3. Image staging installs the official Claude extension only when Claude Code is selected. <!-- @impl: openvscode/agent-sidebar/src/package-extension.ts::stageSidebarExtension --> <!-- @test: openvscode/agent-sidebar/test/packaging.test.ts (REQ-IDE-005 AC1: stages native Pi, official Claude, and empty unsupported inventories) -->
4. The packaged unsupported base inventory remains extension-free after initialization. <!-- @impl: entrypoint.sh::_openvscode_extensions_dir --> <!-- @test: host/__tests__/unsupported-ide-inventory.test.js (REQ-IDE-017 AC1: unsupported inventory remains extension-free after initialization) -->

**Constraints:** Compatibility preservation adds no code-server or Code OSS patch and changes no Bump Shadow Pins ownership. [REQ-IDE-011](#req-ide-011-review-with-pi-explorer-action) AC2/AC3 own the Explorer attachment and ask-mode submission.

**Priority:** P1

**Dependencies:** [REQ-IDE-005](#req-ide-005-selected-native-ide-agent), [REQ-IDE-011](#req-ide-011-review-with-pi-explorer-action), [REQ-IDE-014](#req-ide-014-review-with-pi-editor-context-action), [REQ-IDE-017](#req-ide-017-unsupported-ide-inventory-runtime-metadata), [REQ-IDE-019](#req-ide-019-codeflare-eligibility-in-editor-inline-chat)

**Verification:** Automated: [packaging.test.ts](../../openvscode/agent-sidebar/test/packaging.test.ts), [unsupported-ide-inventory.test.js](../../host/__tests__/unsupported-ide-inventory.test.js)

**Status:** Implemented

---

### REQ-IDE-024: Codeflare Browser IDE welcome

**Intent:** Every Browser IDE opens with a Codeflare-owned explanation of the editor’s traditional and agentic roles, while agent controls remain truthful to the selected inventory.

**Applies To:** User

**Acceptance Criteria:**

1. Pi, Claude, and unsupported sessions open exactly one startup welcome editor: Codeflare's non-empty owned HTML. <!-- @impl: openvscode/agent-sidebar/src/welcome-extension.ts::activate --> <!-- @impl: openvscode/claude/managed-settings.mjs::buildBaseOpenVscodeSettings --> <!-- @impl: Dockerfile::codeflare-welcome --> <!-- @test: openvscode/agent-sidebar/test/welcome-extension.test.ts (REQ-IDE-024 AC1+AC4: every inventory opens one welcome editor with its fixed primary action) --> <!-- @test: openvscode/claude/test/managed-settings.test.mjs (REQ-IDE-009 + REQ-IDE-021 + REQ-IDE-024: base settings suppress the legacy startup editor) -->
2. The welcome editor explains full VS Code availability, the observability-plane role, and the shared isolated ephemeral container. <!-- @impl: openvscode/agent-sidebar/src/welcome.ts::renderWelcomeHtml --> <!-- @test: openvscode/agent-sidebar/test/welcome.test.ts (REQ-IDE-024 AC2+AC5+AC7: welcome HTML renders universal editor foundations and the selected native plane without external content) -->
3. The welcome editor adapts to light and dark themes, responsive viewport widths, and reduced-motion preferences. <!-- @impl: openvscode/agent-sidebar/src/welcome.ts::renderWelcomeHtml --> <!-- @manual: Use the Welcome presentation row in Browser IDE native manual acceptance. -->
4. The welcome action opens Codeflare Chat for Pi, opens the official Claude Code panel for Claude, and exposes no agent action for unsupported selections. <!-- @impl: openvscode/agent-sidebar/src/welcome.ts::buildWelcomePresentation --> <!-- @impl: openvscode/agent-sidebar/src/welcome-extension.ts::activate --> <!-- @test: openvscode/agent-sidebar/test/welcome-extension.test.ts (REQ-IDE-024 AC1+AC4: every inventory opens one welcome editor with its fixed primary action) --> <!-- @test: openvscode/agent-sidebar/test/welcome.test.ts (REQ-IDE-024 AC4+AC7: every inventory gets an honest fixed welcome action) --> <!-- @test: openvscode/agent-sidebar/test/welcome.test.ts (REQ-IDE-024 AC4: only exact Pi and Claude selections enable an IDE agent) -->
5. The welcome extension loads no external content. <!-- @impl: openvscode/agent-sidebar/src/welcome.ts::renderWelcomeHtml --> <!-- @test: openvscode/agent-sidebar/test/welcome.test.ts (REQ-IDE-024 AC2+AC5+AC7: welcome HTML renders universal editor foundations and the selected native plane without external content) -->
6. The welcome extension contributes no Chat participant, language-model provider, or agent view and leaves agent inventory ownership unchanged. <!-- @impl: openvscode/agent-sidebar/welcome-package.json::contributes --> <!-- @impl: Dockerfile::codeflare-welcome --> <!-- @test: openvscode/agent-sidebar/test/packaging.test.ts (REQ-IDE-024 AC6: the shared welcome extension contributes no agent surface) -->
7. The welcome editor identifies native Pi, official Claude Code, or editor-only mode according to the selected inventory. <!-- @impl: openvscode/agent-sidebar/src/welcome.ts::buildWelcomePresentation --> <!-- @impl: openvscode/agent-sidebar/src/welcome.ts::renderWelcomeHtml --> <!-- @test: openvscode/agent-sidebar/test/welcome.test.ts (REQ-IDE-024 AC4+AC7: every inventory gets an honest fixed welcome action) --> <!-- @test: openvscode/agent-sidebar/test/welcome.test.ts (REQ-IDE-024 AC2+AC5+AC7: welcome HTML renders universal editor foundations and the selected native plane without external content) -->

**Constraints:**

- The keyboard-accessible welcome package is installed without modifying code-server or Code OSS source.

**Priority:** P1

**Dependencies:** [REQ-IDE-005](#req-ide-005-selected-native-ide-agent), [REQ-IDE-009](#req-ide-009-frictionless-workspace-open-for-every-ide-agent), [REQ-IDE-017](#req-ide-017-unsupported-ide-inventory-runtime-metadata)

**Verification:** Automated: [welcome-extension.test.ts](../../openvscode/agent-sidebar/test/welcome-extension.test.ts), [welcome.test.ts](../../openvscode/agent-sidebar/test/welcome.test.ts), [packaging.test.ts](../../openvscode/agent-sidebar/test/packaging.test.ts), [managed-settings.test.mjs](../../openvscode/claude/test/managed-settings.test.mjs); Manual: [Browser IDE native manual acceptance](../../documentation/lanes/terminal-and-ide.md#browser-ide-native-manual-acceptance)

**Status:** Implemented

---

<a id="req-ide-025-shared-ide-pi-surface-isolation"></a>
### REQ-IDE-025: Shared IDE Pi conversation

**Intent:** Panel and editor turns share one persistent IDE Pi conversation without using the terminal runtime.

**Applies To:** User

**Acceptance Criteria:**

1. Participant requests use the local Pi runtime for generation, never either compatibility provider's generation path. <!-- @impl: openvscode/agent-sidebar/src/extension.ts::activate --> <!-- @impl: openvscode/agent-sidebar/src/pi/node-rpc-backend.ts::NodePiProcessSpawner --> <!-- @test: openvscode/agent-sidebar/test/activation.test.ts (REQ-IDE-025 AC1 + REQ-IDE-034: panel requests run Pi without Inline diagnostics or provider generation) --> <!-- @test: openvscode/agent-sidebar/test/activation.test.ts (REQ-IDE-020 + REQ-IDE-026 + REQ-IDE-029 + REQ-IDE-033 + REQ-IDE-034: inline edits stay bound to the invoking host document) -->
2. The Browser IDE creates at most one lazy IDE-owned Pi process, separate from terminal Pi. <!-- @impl: openvscode/agent-sidebar/src/pi/native-chat.ts::NativePiRuntime --> <!-- @impl: openvscode/agent-sidebar/src/extension.ts::activate --> <!-- @test: openvscode/agent-sidebar/test/activation.test.ts (REQ-IDE-025: panel-first then native inline edit reuses one unrestricted IDE Pi conversation) -->
3. Panel and editor turns retain one in-memory Pi conversation. <!-- @impl: openvscode/agent-sidebar/src/pi/native-chat.ts::NativePiRuntime --> <!-- @test: openvscode/agent-sidebar/test/native-chat.test.ts (REQ-IDE-025: panel and native inline edit turns reuse one backend with surface-specific output) -->
4. An editor request dispatches exactly one current prompt into the shared IDE Pi conversation. <!-- @impl: preseed/agents/pi/extensions/inline-edit.ts::registerInlineEditMode --> <!-- @impl: openvscode/agent-sidebar/src/pi/node-rpc-backend.ts::PiRpcBackend --> <!-- @test: host/__tests__/pi-inline-edit-mode.test.js (REQ-IDE-025: inline result mode isolates provider tools and context then restores panel tools) -->

**Constraints:**

- The fixed local `pi --mode rpc --no-session --no-themes` process serializes all IDE turns.
- Surface-specific authority follows [REQ-IDE-061](#req-ide-061-ide-pi-turn-tool-isolation).
- Active cancellation or backend failure follows [REQ-IDE-008](#req-ide-008-ide-agent-process-lifecycle) process-generation ownership.

**Priority:** P1

**Dependencies:** [REQ-IDE-007](#req-ide-007-ide-guarded-approval), [REQ-IDE-008](#req-ide-008-ide-agent-process-lifecycle), [REQ-IDE-019](#req-ide-019-codeflare-eligibility-in-editor-inline-chat)

**Verification:** Automated: [activation.test.ts](../../openvscode/agent-sidebar/test/activation.test.ts), [native-chat.test.ts](../../openvscode/agent-sidebar/test/native-chat.test.ts), [pi-inline-edit-mode.test.js](../../host/__tests__/pi-inline-edit-mode.test.js)

**Status:** Implemented

---

### REQ-IDE-061: IDE Pi turn tool isolation

**Intent:** Panel permissions remain intact while an Inline editor turn exposes only its proposal capability.

**Applies To:** User

**Acceptance Criteria:**

1. Panel turns retain their existing unrestricted tool set and conversation context without editor permission prompts. <!-- @impl: openvscode/agent-sidebar/src/pi/vscode-approval-host.ts::VsCodeApprovalHost --> <!-- @impl: preseed/agents/pi/extensions/inline-edit.ts::registerInlineEditMode --> <!-- @test: host/__tests__/pi-inline-edit-mode.test.js (REQ-IDE-025: inline result mode isolates provider tools and context then restores panel tools) --> <!-- @test: openvscode/agent-sidebar/test/vscode-approval-host.test.ts (REQ-IDE-007 AC2: Pi Edit Write and Bash need no confirmation and open no editor tabs) -->
2. During an editor turn, the model can invoke only the host-owned editor-result capability for the full turn. <!-- @impl: preseed/agents/pi/extensions/inline-edit.ts::registerInlineEditMode --> <!-- @impl: preseed/agents/pi/extensions/inline-edit.ts::constrainInlineOpenAiPayload --> <!-- @impl: preseed/agents/pi/extensions/capability-helpers.ts::registerInitialToolFilter --> <!-- @test: host/__tests__/pi-inline-edit-mode.test.js (REQ-IDE-025: inline result mode isolates provider tools and context then restores panel tools) -->
3. Editor settlement restores the exact prior panel tool set before allowing the next turn. <!-- @impl: preseed/agents/pi/extensions/inline-edit.ts::registerInlineEditMode --> <!-- @test: host/__tests__/pi-inline-edit-mode.test.js (REQ-IDE-025: inline result mode isolates provider tools and context then restores panel tools) -->

**Constraints:** The pinned Pi runtime awaits extension settlement handlers before emitting external settlement.

**Priority:** P1

**Dependencies:** [REQ-IDE-007](#req-ide-007-ide-guarded-approval), [REQ-IDE-025](#req-ide-025-shared-ide-pi-conversation)

**Verification:** Automated: [pi-inline-edit-mode.test.js](../../host/__tests__/pi-inline-edit-mode.test.js), [vscode-approval-host.test.ts](../../openvscode/agent-sidebar/test/vscode-approval-host.test.ts)

**Status:** Implemented

---

### REQ-IDE-026: Native Inline Chat edit validation

**Intent:** Only bounded edits that still match the captured invoking document can enter the host-owned native Inline Chat transaction.

**Applies To:** User

**Acceptance Criteria:**

1. An edit result contains between one and 64 edits. <!-- @test: openvscode/agent-sidebar/test/inline-edit-validation.test.ts (REQ-IDE-026 AC1: accepts exactly 64 distinct edits in document order) --> <!-- @impl: openvscode/agent-sidebar/src/pi/node-rpc-backend.ts::parseInlineEditResult --> <!-- @impl: openvscode/agent-sidebar/src/pi/inline-edit-validation.ts::validateInlineTextEdits --> <!-- @test: openvscode/agent-sidebar/test/inline-edit-validation.test.ts (REQ-IDE-026: empty inline edit proposals fail closed) --> <!-- @test: openvscode/agent-sidebar/test/inline-edit-validation.test.ts (REQ-IDE-026: more than 64 inline edits fail closed) --> <!-- @test: openvscode/agent-sidebar/test/backend-generation.test.ts (REQ-IDE-026: inline Pi rejects more than 64 proposed edits and retires the backend) -->
2. The combined replacement text is at most 256 KiB in UTF-8. <!-- @test: openvscode/agent-sidebar/test/inline-edit-validation.test.ts (REQ-IDE-026 AC2: accepts exactly 256 KiB combined UTF-8 and rejects one extra byte) --> <!-- @impl: openvscode/agent-sidebar/src/pi/node-rpc-backend.ts::parseInlineEditResult --> <!-- @impl: openvscode/agent-sidebar/src/pi/inline-edit-validation.ts::validateInlineTextEdits --> <!-- @test: openvscode/agent-sidebar/test/inline-edit-validation.test.ts (REQ-IDE-026: inline edit payloads above 256 KiB fail closed) -->
3. Every coordinate is a non-negative safe integer whose start does not follow its end. <!-- @test: openvscode/agent-sidebar/test/inline-edit-validation.test.ts (REQ-IDE-026 AC3: rejects ${coordinate}=${String(value)} as a non-safe coordinate) --> <!-- @impl: openvscode/agent-sidebar/src/pi/node-rpc-backend.ts::parseInlineEditResult --> <!-- @test: openvscode/agent-sidebar/test/inline-edit-validation.test.ts (REQ-IDE-026: invalid inline edit coordinates fail closed) -->
4. Accepted edits are deterministically ordered and contain neither a repeated start nor a crossing range. <!-- @impl: openvscode/agent-sidebar/src/pi/node-rpc-backend.ts::parseInlineEditResult --> <!-- @impl: openvscode/agent-sidebar/src/pi/inline-edit-validation.ts::validateInlineTextEdits --> <!-- @test: openvscode/agent-sidebar/test/inline-edit-validation.test.ts (REQ-IDE-026: adjacent non-overlapping inline edits are accepted and ordered) --> <!-- @test: openvscode/agent-sidebar/test/inline-edit-validation.test.ts (REQ-IDE-026: repeated edit starts fail closed) --> <!-- @test: openvscode/agent-sidebar/test/inline-edit-validation.test.ts (REQ-IDE-026: overlapping inline edits fail closed) -->
5. Every edit position lies within the captured invoking document. <!-- @impl: openvscode/agent-sidebar/src/pi/inline-edit-validation.ts::validateInlineTextEdits --> <!-- @test: openvscode/agent-sidebar/test/inline-edit-validation.test.ts (REQ-IDE-026: out-of-bounds inline edits fail closed) -->
6. The invoking document version still equals its captured version when the host emits edits. <!-- @impl: openvscode/agent-sidebar/src/extension.ts::activate --> <!-- @impl: openvscode/agent-sidebar/src/pi/inline-edit-validation.ts::validateInlineTextEdits --> <!-- @test: openvscode/agent-sidebar/test/inline-edit-validation.test.ts (REQ-IDE-026: stale document versions fail closed) -->

**Constraints:**

- Any validation failure prevents host edit emission; envelope validation belongs to [REQ-IDE-030](#req-ide-030-native-inline-chat-result-envelope).
- Dispatch-error isolation belongs to [REQ-IDE-028](#req-ide-028-native-inline-chat-dispatch-error-isolation).
- Rendered native transaction acceptance belongs to [REQ-IDE-020](#req-ide-020-native-pi-editor-proposal-execution), not edit validation.

**Priority:** P1

**Dependencies:** [REQ-IDE-008](#req-ide-008-ide-agent-process-lifecycle), [REQ-IDE-061](#req-ide-061-ide-pi-turn-tool-isolation), [REQ-IDE-030](#req-ide-030-native-inline-chat-result-envelope)

**Verification:** Automated: [Edit validation](../../openvscode/agent-sidebar/test/inline-edit-validation.test.ts), [RPC result validation](../../openvscode/agent-sidebar/test/backend-generation.test.ts), [invoking-document integration](../../openvscode/agent-sidebar/test/activation.test.ts)

**Status:** Implemented

---

### REQ-IDE-027: Native Pi panel reasoning and bounded progress

**Intent:** A Pi user can follow a long native panel turn without waiting behind an unbounded list of repetitive tool messages.

**Applies To:** User

**Acceptance Criteria:**

1. Panel turns stream provider-emitted reasoning through Code OSS's native thinking UI separately from the final answer. <!-- @impl: openvscode/agent-sidebar/src/pi/node-rpc-backend.ts::PiRpcBackend --> <!-- @impl: openvscode/agent-sidebar/src/extension.ts::activate --> <!-- @test: openvscode/agent-sidebar/test/backend-generation.test.ts (REQ-IDE-027: a native Pi panel turn streams reasoning, bounds tool progress, and settles with its answer) --> <!-- @test: openvscode/agent-sidebar/test/activation.test.ts (REQ-IDE-025: panel-first then native inline edit reuses one unrestricted IDE Pi conversation) --> <!-- @manual: Use the Panel thinking row in Browser IDE native manual acceptance. -->
2. Reasoning-capable OpenAI Responses panel turns request provider-authored detailed summaries instead of waiting silently for answer text. <!-- @impl: preseed/agents/pi/extensions/inline-edit.ts::requestSidebarReasoningSummary --> <!-- @test: host/__tests__/pi-inline-edit-mode.test.js (REQ-IDE-027: sidebar panel requests ask OpenAI Responses models for visible reasoning summaries) -->
3. A panel turn reports each bounded tool-activity category at most once. <!-- @impl: openvscode/agent-sidebar/src/pi/node-rpc-backend.ts::PiRpcBackend --> <!-- @test: openvscode/agent-sidebar/test/backend-generation.test.ts (REQ-IDE-027: a native Pi panel turn streams reasoning, bounds tool progress, and settles with its answer) -->

**Constraints:**

- Tool progress exposes neither command arguments nor file contents.
- The thinking UI receives provider-authored reasoning or summaries, never hidden raw chain-of-thought.
- Editor Inline Chat remains a host-owned edit transaction and does not render final-answer markdown.
- code-server and Code OSS source remain unmodified.

**Priority:** P2

**Dependencies:** [REQ-IDE-005](#req-ide-005-selected-native-ide-agent), [REQ-IDE-025](#req-ide-025-shared-ide-pi-surface-isolation)

**Verification:** Automated: [backend-generation.test.ts](../../openvscode/agent-sidebar/test/backend-generation.test.ts), [activation.test.ts](../../openvscode/agent-sidebar/test/activation.test.ts), [pi-inline-edit-mode.test.js](../../host/__tests__/pi-inline-edit-mode.test.js); Manual: [Browser IDE native manual acceptance](../../documentation/lanes/terminal-and-ide.md#browser-ide-native-manual-acceptance)

**Status:** Implemented

---

### REQ-IDE-028: Native Inline Chat dispatch-error isolation

**Intent:** An editor request fails closed when its nested Pi dispatch fails without allowing unrelated extension errors to discard a valid result.

**Applies To:** User

**Acceptance Criteria:**

1. An error attributed to the active editor command rejects that editor request. <!-- @impl: openvscode/agent-sidebar/src/pi/node-rpc-backend.ts::PiRpcBackend --> <!-- @test: openvscode/agent-sidebar/test/backend-generation.test.ts (REQ-IDE-028: inline command extension errors reject immediately and retire the backend) -->
2. A later panel or editor request is not blocked by that command-failed request. <!-- @test: openvscode/agent-sidebar/test/backend-generation.test.ts (REQ-IDE-028 AC2+AC4: ${nextMode} succeeds after a real backend ${failure} failure) --> <!-- @impl: openvscode/agent-sidebar/src/pi/native-chat.ts::NativePiRuntime --> <!-- @impl: openvscode/agent-sidebar/src/pi/node-rpc-backend.ts::PiRpcBackend --> <!-- @test: openvscode/agent-sidebar/test/backend-generation.test.ts (REQ-IDE-028: inline command extension errors reject immediately and retire the backend) --> <!-- @test: openvscode/agent-sidebar/test/native-chat.test.ts (REQ-IDE-008: protocol or process failure retires the backend before replacement) -->
3. An asynchronous failure starting the editor turn after command acceptance rejects that editor request. <!-- @impl: openvscode/agent-sidebar/src/pi/node-rpc-backend.ts::PiRpcBackend --> <!-- @test: openvscode/agent-sidebar/test/backend-generation.test.ts (REQ-IDE-028: asynchronous inline dispatch errors reject after command acceptance and retire the backend) -->
4. A later panel or editor request is not blocked by that asynchronously failed request. <!-- @test: openvscode/agent-sidebar/test/backend-generation.test.ts (REQ-IDE-028 AC2+AC4: ${nextMode} succeeds after a real backend ${failure} failure) --> <!-- @impl: openvscode/agent-sidebar/src/pi/native-chat.ts::NativePiRuntime --> <!-- @impl: openvscode/agent-sidebar/src/pi/node-rpc-backend.ts::PiRpcBackend --> <!-- @test: openvscode/agent-sidebar/test/backend-generation.test.ts (REQ-IDE-028: asynchronous inline dispatch errors reject after command acceptance and retire the backend) --> <!-- @test: openvscode/agent-sidebar/test/native-chat.test.ts (REQ-IDE-008: protocol or process failure retires the backend before replacement) -->
5. An unrelated extension error does not prevent a valid editor request from returning its result. <!-- @impl: openvscode/agent-sidebar/src/pi/node-rpc-backend.ts::PiRpcBackend --> <!-- @test: openvscode/agent-sidebar/test/backend-generation.test.ts (REQ-IDE-028: unrelated extension errors do not discard a valid inline result) -->

**Constraints:**

- Runtime dispatch errors are owned only while an editor turn is active.
- No timeout, third process, Code OSS patch, or direct-write replay is introduced.

**Priority:** P1

**Dependencies:** [REQ-IDE-008](#req-ide-008-ide-agent-process-lifecycle), [REQ-IDE-025](#req-ide-025-shared-ide-pi-surface-isolation)

**Verification:** Automated: [backend-generation.test.ts](../../openvscode/agent-sidebar/test/backend-generation.test.ts), [native-chat.test.ts](../../openvscode/agent-sidebar/test/native-chat.test.ts)

**Status:** Implemented

---

### REQ-IDE-029: Native Inline Chat feedback

**Intent:** A user can follow an editor request while the host retains bounded context about the completed result.

**Applies To:** User

**Acceptance Criteria:**

1. An accepted editor request immediately shows no more than two progress updates while native Inline Chat is active. <!-- @impl: openvscode/agent-sidebar/src/extension.ts::activate --> <!-- @impl: openvscode/agent-sidebar/src/pi/node-rpc-backend.ts::PiRpcBackend --> <!-- @test: openvscode/agent-sidebar/test/activation.test.ts (REQ-IDE-020 + REQ-IDE-026 + REQ-IDE-029 + REQ-IDE-033 + REQ-IDE-034: inline edits stay bound to the invoking host document) --> <!-- @manual: Use the Inline feedback row in Browser IDE native manual acceptance. -->
2. Every completed Inline result carries one bounded what-and-why summary in result details. <!-- @impl: openvscode/agent-sidebar/src/extension.ts::activate --> <!-- @test: openvscode/agent-sidebar/test/activation.test.ts (REQ-IDE-029 + REQ-IDE-030: an Inline no-change result explains itself without an editor transaction) --> <!-- @test: openvscode/agent-sidebar/test/activation.test.ts (REQ-IDE-020 + REQ-IDE-026 + REQ-IDE-029 + REQ-IDE-033 + REQ-IDE-034: inline edits stay bound to the invoking host document) -->
3. An edit result reports its edit count in result details. <!-- @impl: openvscode/agent-sidebar/src/extension.ts::activate --> <!-- @test: openvscode/agent-sidebar/test/activation.test.ts (REQ-IDE-020 + REQ-IDE-026 + REQ-IDE-029 + REQ-IDE-033 + REQ-IDE-034: inline edits stay bound to the invoking host document) -->
4. A no-change result renders its bounded summary. <!-- @impl: openvscode/agent-sidebar/src/extension.ts::activate --> <!-- @test: openvscode/agent-sidebar/test/activation.test.ts (REQ-IDE-029 + REQ-IDE-030: an Inline no-change result explains itself without an editor transaction) --> <!-- @manual: Use the Inline feedback row in Browser IDE native manual acceptance. -->
5. A no-change result invokes no native text-edit method. <!-- @impl: openvscode/agent-sidebar/src/extension.ts::activate --> <!-- @test: openvscode/agent-sidebar/test/activation.test.ts (REQ-IDE-029 + REQ-IDE-030: an Inline no-change result explains itself without an editor transaction) -->
6. Unstructured final-answer markdown remains hidden from the transactional editor response. <!-- @impl: openvscode/agent-sidebar/src/pi/node-rpc-backend.ts::PiRpcBackend --> <!-- @impl: openvscode/agent-sidebar/src/extension.ts::activate --> <!-- @test: openvscode/agent-sidebar/test/backend-generation.test.ts (REQ-IDE-029 + REQ-IDE-030: inline Pi returns one host-correlated edit result without markdown) -->

**Constraints:**

- Feedback is a concise authored explanation, never raw chain-of-thought.
- A response without pending confirmation is excluded from the pinned Inline view; result-detail visibility is secondary and not durable.
- Review lifecycle ownership belongs to [REQ-IDE-033](#req-ide-033-controller-owned-inline-review-lifecycle).
- code-server and Code OSS source remain unmodified.

**Priority:** P2

**Dependencies:** [REQ-IDE-020](#req-ide-020-native-pi-editor-proposal-execution), [REQ-IDE-026](#req-ide-026-native-inline-chat-edit-validation), [REQ-IDE-030](#req-ide-030-native-inline-chat-result-envelope), [REQ-IDE-033](#req-ide-033-controller-owned-inline-review-lifecycle)

**Verification:** Automated: [activation.test.ts](../../openvscode/agent-sidebar/test/activation.test.ts), [backend-generation.test.ts](../../openvscode/agent-sidebar/test/backend-generation.test.ts); Manual: [Browser IDE native manual acceptance](../../documentation/lanes/terminal-and-ide.md#browser-ide-native-manual-acceptance)

**Status:** Implemented

---

### REQ-IDE-030: Native Inline Chat result envelope

**Intent:** Only one host-correlated edit or no-change result with a bounded explanation can cross from Pi into an editor response.

**Applies To:** User

**Acceptance Criteria:**

1. Exactly one result is bound to the host-owned active process generation and editor turn. <!-- @impl: preseed/agents/pi/extensions/inline-edit.ts::registerInlineEditMode --> <!-- @impl: openvscode/agent-sidebar/src/pi/node-rpc-backend.ts::parseInlineEditResult --> <!-- @impl: openvscode/agent-sidebar/src/pi/node-rpc-backend.ts::PiRpcBackend --> <!-- @test: host/__tests__/pi-inline-edit-mode.test.js (REQ-IDE-030: inline results use host correlation and reject duplicates) --> <!-- @test: openvscode/agent-sidebar/test/backend-generation.test.ts (REQ-IDE-029 + REQ-IDE-030: inline Pi returns one host-correlated edit result without markdown) --> <!-- @test: openvscode/agent-sidebar/test/backend-generation.test.ts (REQ-IDE-030: a late result cannot settle a retired process generation) -->
2. The model receives no host request ID during an Inline turn. <!-- @impl: preseed/agents/pi/extensions/inline-edit.ts::registerInlineEditMode --> <!-- @test: host/__tests__/pi-inline-edit-mode.test.js (REQ-IDE-025: inline result mode isolates provider tools and context then restores panel tools) -->
3. The result is one to 64 edits, except an already-satisfied request or one with no valid safe edit may return a zero-edit explanation. <!-- @impl: preseed/agents/pi/extensions/inline-edit.ts::registerInlineEditMode --> <!-- @impl: openvscode/agent-sidebar/src/pi/node-rpc-backend.ts::parseInlineEditResult --> <!-- @test: host/__tests__/pi-inline-edit-mode.test.js (REQ-IDE-030: inline results use host correlation and reject duplicates) --> <!-- @test: openvscode/agent-sidebar/test/backend-generation.test.ts (REQ-IDE-030: inline Pi returns a host-correlated no-change result) --> <!-- @test: openvscode/agent-sidebar/test/backend-generation.test.ts (REQ-IDE-030: inline result outcome and edit cardinality must agree) -->
4. Every accepted result includes one trimmed, single-line explanation of at most 500 characters. <!-- @test: openvscode/agent-sidebar/test/backend-generation.test.ts (REQ-IDE-030 AC4: accepts a 500-character summary but refuses surrounding whitespace) --> <!-- @impl: preseed/agents/pi/extensions/inline-edit.ts::registerInlineEditMode --> <!-- @impl: openvscode/agent-sidebar/src/pi/node-rpc-backend.ts::parseInlineEditResult --> <!-- @test: openvscode/agent-sidebar/test/backend-generation.test.ts (REQ-IDE-030: inline result summaries are bounded plain text and fail closed) -->
5. After an invalid raw result, Pi may submit another attempt within the same turn, up to three total attempts; the first valid result is accepted. <!-- @test: openvscode/agent-sidebar/test/backend-generation.test.ts (REQ-IDE-030 AC5:) --> <!-- @impl: openvscode/agent-sidebar/src/pi/node-rpc-backend.ts::PiRpcBackend --> <!-- @test: openvscode/agent-sidebar/test/backend-generation.test.ts (REQ-IDE-030: inline Pi accepts a valid retry after one invalid raw result) -->
6. Settlement without a valid result reports outcome, summary, edit-count, or geometry failure without result content. <!-- @test: openvscode/agent-sidebar/test/backend-generation.test.ts (REQ-IDE-030 AC6: invalid-only ${category} settlement withholds result content) --> <!-- @impl: openvscode/agent-sidebar/src/pi/node-rpc-backend.ts::parseInlineEditResult --> <!-- @impl: openvscode/agent-sidebar/src/pi/node-rpc-backend.ts::PiRpcBackend --> <!-- @test: openvscode/agent-sidebar/test/backend-generation.test.ts (REQ-IDE-030: invalid-only settlement reports a bounded result category) -->
7. A second valid result applies no additional editor changes. <!-- @impl: preseed/agents/pi/extensions/inline-edit.ts::registerInlineEditMode --> <!-- @impl: openvscode/agent-sidebar/src/pi/node-rpc-backend.ts::PiRpcBackend --> <!-- @test: openvscode/agent-sidebar/test/backend-generation.test.ts (REQ-IDE-030: inline Pi rejects a duplicate result and retires the backend) -->

**Constraints:**

- Result fields cannot name another URI, choose another tool, or request direct filesystem mutation.
- Unknown provider payload shapes are not rewritten speculatively.
- Any envelope failure prevents host edit emission.

**Priority:** P1

**Dependencies:** [REQ-IDE-008](#req-ide-008-ide-agent-process-lifecycle), [REQ-IDE-025](#req-ide-025-shared-ide-pi-surface-isolation)

**Verification:** Automated: [pi-inline-edit-mode.test.js](../../host/__tests__/pi-inline-edit-mode.test.js), [backend-generation.test.ts](../../openvscode/agent-sidebar/test/backend-generation.test.ts)

**Status:** Implemented

---

### REQ-IDE-033: Controller-owned Inline review lifecycle

**Intent:** Editor Inline Chat uses the invoking host document and leaves review settlement entirely to the pinned Inline controller.

**Applies To:** User

**Acceptance Criteria:**

1. An editor request derives document content, selection, edit target, and version from the host-supplied editor location captured for that request. <!-- @impl: openvscode/agent-sidebar/src/extension.ts::parseInlineEditorLocation --> <!-- @impl: openvscode/agent-sidebar/src/pi/vscode-native-chat.ts::collectNativePiPromptInput --> <!-- @test: openvscode/agent-sidebar/test/activation.test.ts (REQ-IDE-020 + REQ-IDE-026 + REQ-IDE-029 + REQ-IDE-033 + REQ-IDE-034: inline edits stay bound to the invoking host document) -->
2. Missing, malformed, closed, non-file, or out-of-workspace editor location data starts no Pi turn and emits no edits. <!-- @impl: openvscode/agent-sidebar/src/extension.ts::parseInlineEditorLocation --> <!-- @impl: openvscode/agent-sidebar/src/extension.ts::activate --> <!-- @test: openvscode/agent-sidebar/test/activation.test.ts (REQ-IDE-033: missing or malformed host editor location fails before Pi or edit emission) --> <!-- @test: openvscode/agent-sidebar/test/activation.test.ts (REQ-IDE-033: ${invalid} host editor location emits no accepted edit) -->
3. A valid edit-producing editor turn emits one empty start marker, one non-empty text-edit batch, and one completion marker for the invoking URI. <!-- @impl: openvscode/agent-sidebar/src/extension.ts::activate --> <!-- @test: openvscode/agent-sidebar/test/activation.test.ts (REQ-IDE-020 + REQ-IDE-026 + REQ-IDE-029 + REQ-IDE-033 + REQ-IDE-034: inline edits stay bound to the invoking host document) -->
4. Codeflare emits no review confirmation, notification action, Chat Editing command, or document reopen request. <!-- @impl: openvscode/agent-sidebar/src/extension.ts::activate --> <!-- @test: openvscode/agent-sidebar/test/activation.test.ts (REQ-IDE-020 + REQ-IDE-026 + REQ-IDE-029 + REQ-IDE-033 + REQ-IDE-034: inline edits stay bound to the invoking host document) -->
5. The managed Pi profile does not automatically open the chat-edited file in another editor. <!-- @impl: openvscode/claude/managed-settings.mjs::buildPiOpenVscodeSettings --> <!-- @test: openvscode/claude/test/managed-settings.test.mjs (REQ-IDE-018 + REQ-IDE-019 AC6 + REQ-IDE-021 AC1 + REQ-IDE-033: Pi settings keep Inline edits in the invoking editor) -->
6. Native Keep accepts the current Inline session, while native Close rejects it and disposes controller-owned state. <!-- @manual: Use the Native Keep and Close row in Browser IDE native manual acceptance. -->
7. A new Inline request reaches Codeflare immediately after both Keep and Close without a document-URI error or duplicate editor. <!-- @manual: Use the Immediate Inline reentry row in Browser IDE native manual acceptance. -->

**Constraints:**

- Codeflare never falls back to whichever editor is active when the participant runs.
- Codeflare does not patch code-server or Code OSS.
- Panel turns retain unrestricted tools and the shared IDE Pi conversation.

**Priority:** P1

**Dependencies:** [REQ-IDE-020](#req-ide-020-native-pi-editor-proposal-execution), [REQ-IDE-025](#req-ide-025-shared-ide-pi-surface-isolation), [REQ-IDE-026](#req-ide-026-native-inline-chat-edit-validation), [REQ-IDE-030](#req-ide-030-native-inline-chat-result-envelope)

**Verification:** Automated: [activation.test.ts](../../openvscode/agent-sidebar/test/activation.test.ts), [managed-settings.test.mjs](../../openvscode/claude/test/managed-settings.test.mjs); Manual: [Browser IDE native manual acceptance](../../documentation/lanes/terminal-and-ide.md#browser-ide-native-manual-acceptance)

**Status:** Implemented

---

### REQ-IDE-034: Bounded Inline lifecycle diagnostics

**Intent:** An operator can distinguish stale rollout, wrong invocation surface, and edit/session URI mismatch from one failed Inline request.

**Applies To:** Operator

**Acceptance Criteria:**

1. Pi activation records one diagnostic revision and the effective edited-file-opening and built-in-AI settings. <!-- @impl: openvscode/agent-sidebar/src/extension.ts::createInlineDiagnostics --> <!-- @test: openvscode/agent-sidebar/test/activation.test.ts (REQ-IDE-005 AC5 + REQ-IDE-013 AC1 + REQ-IDE-019 AC2+AC5 + REQ-IDE-034: native Pi registers account-free panel and editor Chat) -->
2. Each admitted editor request records its editor location, sanitized invoking-resource identity, version, and selection without recording document content. <!-- @impl: openvscode/agent-sidebar/src/extension.ts::createInlineDiagnostics --> <!-- @test: openvscode/agent-sidebar/test/activation.test.ts (REQ-IDE-020 + REQ-IDE-026 + REQ-IDE-029 + REQ-IDE-033 + REQ-IDE-034: inline edits stay bound to the invoking host document) -->
3. The active request records at most 16 tab-change events. Snapshot recording expires 15 seconds after turn admission, so delayed results can miss immediate, three-second or eight-second snapshots. <!-- @impl: openvscode/agent-sidebar/src/extension.ts::createInlineDiagnostics --> <!-- @test: openvscode/agent-sidebar/test/activation.test.ts (REQ-IDE-034 AC5: Inline diagnostics cap tab events and line length) --> <!-- @test: openvscode/agent-sidebar/test/activation.test.ts (REQ-IDE-020 + REQ-IDE-026 + REQ-IDE-029 + REQ-IDE-033 + REQ-IDE-034: inline edits stay bound to the invoking host document) --> <!-- @test: openvscode/agent-sidebar/test/activation.test.ts (REQ-IDE-034 AC3: delayed Inline diagnostics record three-second and eight-second snapshots) --> <!-- @test: openvscode/agent-sidebar/test/activation.test.ts (REQ-IDE-034 AC3: a result at the 15-second boundary cannot record Inline snapshots) -->
4. Diagnostics remain in the local Output channel and exclude panel turns. <!-- @impl: openvscode/agent-sidebar/src/extension.ts::createInlineDiagnostics --> <!-- @test: openvscode/agent-sidebar/test/activation.test.ts (REQ-IDE-005 AC5 + REQ-IDE-013 AC1 + REQ-IDE-019 AC2+AC5 + REQ-IDE-034: native Pi registers account-free panel and editor Chat) --> <!-- @test: openvscode/agent-sidebar/test/activation.test.ts (REQ-IDE-025 AC1 + REQ-IDE-034: panel requests run Pi without Inline diagnostics or provider generation) -->
5. A diagnostic message contains at most 12,000 characters before its truncation marker. <!-- @impl: openvscode/agent-sidebar/src/extension.ts::createInlineDiagnostics --> <!-- @test: openvscode/agent-sidebar/test/activation.test.ts (REQ-IDE-034 AC5: Inline diagnostics cap tab events and line length) -->
6. Resource identity retains scheme, authority without userinfo, basename, and stable input type while excluding directory paths, query, fragment, tab labels, and document content. <!-- @impl: openvscode/agent-sidebar/src/extension.ts::describeUri --> <!-- @impl: openvscode/agent-sidebar/src/extension.ts::describeTab --> <!-- @test: openvscode/agent-sidebar/test/activation.test.ts (REQ-IDE-020 + REQ-IDE-026 + REQ-IDE-029 + REQ-IDE-033 + REQ-IDE-034: inline edits stay bound to the invoking host document) -->
7. Extension deactivation cancels delayed diagnostic writes, removes the tab listener, and disposes the Output channel. <!-- @impl: openvscode/agent-sidebar/src/extension.ts::createInlineDiagnostics --> <!-- @impl: openvscode/agent-sidebar/src/extension.ts::deactivate --> <!-- @test: openvscode/agent-sidebar/test/activation.test.ts (REQ-IDE-034 AC7: deactivation cancels delayed diagnostics and the tab listener) -->

**Constraints:**

- Diagnostics do not alter edit, review, navigation, or Pi lifecycle behavior.
- Sanitized diagnostic identity remains local to the Browser IDE session unless the user copies it.

**Priority:** P1

**Dependencies:** [REQ-IDE-033](#req-ide-033-controller-owned-inline-review-lifecycle)

**Verification:** Automated: [activation.test.ts](../../openvscode/agent-sidebar/test/activation.test.ts)

**Status:** Implemented

---

### REQ-IDE-035: Canonical Browser IDE workspace projection

**Intent:** Clean root navigation materializes the fixed workspace under one remote URI identity without exposing the container path publicly.

**Applies To:** User

**Acceptance Criteria:**

1. Clean root navigation opens the fixed session workspace. <!-- @impl: host/src/vscode-proxy.ts::projectVscodeWorkbenchWorkspace --> <!-- @impl: host/src/request-router.ts::createRequestHandler --> <!-- @impl: scripts/ci/smoke-openvscode-sidebar-image.mjs::verifyCodeServerWorkspaceProjection --> <!-- @test: host/__tests__/openvscode-proxy.test.js (projectVscodeWorkbenchWorkspace / REQ-IDE-035 AC1+AC2+AC3+AC4 (canonical fixed workbench configuration)) --> <!-- @test: host/__tests__/request-router.test.js (REQ-IDE-035 AC1+AC2+AC3+AC4: root workbench configuration projection) -->
2. The projected folder URI uses the canonical public browser authority rather than code-server's server-side placeholder. <!-- @impl: host/src/vscode-proxy.ts::projectVscodeWorkbenchWorkspace --> <!-- @impl: host/src/request-router.ts::createRequestHandler --> <!-- @impl: scripts/ci/smoke-openvscode-sidebar-image.mjs::verifyCodeServerWorkspaceProjection --> <!-- @test: host/__tests__/openvscode-proxy.test.js (projectVscodeWorkbenchWorkspace / REQ-IDE-035 AC1+AC2+AC3+AC4 (canonical fixed workbench configuration)) --> <!-- @test: host/__tests__/request-router.test.js (REQ-IDE-035 AC1+AC2+AC3+AC4: root workbench configuration projection) -->
3. Unsafe fixed-workspace initialization fails closed instead of opening an empty window. <!-- @impl: host/src/vscode-proxy.ts::projectVscodeWorkbenchWorkspace --> <!-- @impl: host/src/request-router.ts::createRequestHandler --> <!-- @test: host/__tests__/openvscode-proxy.test.js (projectVscodeWorkbenchWorkspace / REQ-IDE-035 AC1+AC2+AC3+AC4 (canonical fixed workbench configuration)) --> <!-- @test: host/__tests__/request-router.test.js (REQ-IDE-035 AC1+AC2+AC3+AC4: root workbench configuration projection) -->
4. Workspace projection leaves every server-provided IDE setting other than the selected folder unchanged. <!-- @impl: host/src/vscode-proxy.ts::projectVscodeWorkbenchWorkspace --> <!-- @test: host/__tests__/openvscode-proxy.test.js (projectVscodeWorkbenchWorkspace / REQ-IDE-035 AC1+AC2+AC3+AC4 (canonical fixed workbench configuration)) --> <!-- @test: host/__tests__/request-router.test.js (REQ-IDE-035 AC1+AC2+AC3+AC4: root workbench configuration projection) -->

**Notes:** Version-pinned incompatibility conditions are owned by the [container documentation](../../documentation/lanes/container.md#code-server-browser-ide).

**Constraints:**

- The projected authority comes from the authenticated host's canonical external identity.
- code-server and embedded Code OSS remain unpatched.

**Priority:** P1

**Dependencies:** [REQ-IDE-001](#req-ide-001-per-session-browser-ide-served-through-the-worker-proxy), [REQ-IDE-002](#req-ide-002-session-isolated-ide-not-bucket-stable), [REQ-IDE-012](#req-ide-012-fixed-clean-browser-ide-workspace-selection), [REQ-IDE-015](#req-ide-015-clean-browser-ide-url-and-private-workspace-selection)

**Verification:** Automated: [openvscode-proxy.test.js](../../host/__tests__/openvscode-proxy.test.js), [request-router.test.js](../../host/__tests__/request-router.test.js)

**Status:** Implemented

---

### REQ-IDE-036: Persistent user-managed extensions

**Intent:** A user's bounded Open VSX extension selection and contributed User settings survive container replacement while launch remains lazy and packaged agent inventories remain immutable.

**Applies To:** User

**Acceptance Criteria:**

1. Persisted extension records remain inside the documented identity, count, type, and version bounds. <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-036 AC1+AC2:) --> <!-- @impl: openvscode/agent-sidebar/src/extension-persistence.ts::loadExtensionManifest --> <!-- @impl: scripts/browser-ide-extensions.py::_validate_manifest --> <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-036 AC1+AC2+AC3: malformed manifests fail closed and valid manifests round-trip atomically) --> <!-- @test: host/__tests__/browser-ide-extensions.test.js (REQ-IDE-016 AC4 + REQ-IDE-036 AC1+AC2+AC3+AC4+AC5+AC6: captures bounded extension registry without settings loss) -->
2. Persisted contributed User settings remain inside the documented key, value, type, and size bounds. <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-036 AC1+AC2:) --> <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-036 AC2: ignores a non-finite JSON setting without applying or replacing it) --> <!-- @impl: openvscode/agent-sidebar/src/extension-persistence.ts::loadExtensionManifest --> <!-- @impl: scripts/browser-ide-extensions.py::_validate_manifest --> <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-036 AC1+AC2+AC3: malformed manifests fail closed and valid manifests round-trip atomically) --> <!-- @test: host/__tests__/browser-ide-extensions.test.js (REQ-IDE-016 AC4 + REQ-IDE-036 AC1+AC2+AC3+AC4+AC5+AC6: captures bounded extension registry without settings loss) -->
3. Malformed, oversized, redirected, noncanonical, or unknown persisted content remains byte-for-byte unchanged and is ignored. <!-- @impl: openvscode/agent-sidebar/src/extension-persistence.ts::loadExtensionManifest --> <!-- @impl: scripts/browser-ide-extensions.py::_validate_manifest --> <!-- @impl: scripts/browser-ide-extensions.py::_read_json_file --> <!-- @impl: scripts/browser-ide-extensions.py::capture --> <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-036 AC3: redirected manifest parent is ignored without restoring or changing outside bytes) --> <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-036 AC1+AC2+AC3: malformed manifests fail closed and valid manifests round-trip atomically) --> <!-- @test: host/__tests__/browser-ide-extensions.test.js (REQ-IDE-036 AC3: malformed or unsafe manifests stay byte-for-byte unchanged) --> <!-- @test: host/__tests__/browser-ide-extensions.test.js (REQ-IDE-016 AC4 + REQ-IDE-036 AC1+AC2+AC3+AC4+AC5+AC6: captures bounded extension registry without settings loss) --> <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-036 AC3: refuses invalid UTF-8 without applying settings or replacing bytes) -->

**Constraints:**

- User extensions execute arbitrary root-capable container code; code-server admits proposed APIs broadly.
- Open VSX is the only supported gallery. Microsoft Marketplace and private or user-configured galleries are unsupported; the native host's gallery configuration mechanism is not a Codeflare allowlist.
- code-server disables VSIX signatures; TLS to Open VSX is the transport boundary.
- The version-1 regular manifest is bounded to 64 KiB, 50 lowercase IDs, and 32 KiB of settings. Atomic writers use mode 0600; readers do not use that mode as an admission check.
- Records require `version`; optional platform, UTC RFC3339 timestamp, and lowercase hexadecimal SHA-256 fields are bounded; unknown fields are invalid.
- Capture follows [REQ-IDE-062](#req-ide-062-user-extension-intent-capture).
- Managed `extensions.allowed` retains wildcard allowance and a fixed Codeflare entry. Verified company IDs are additive under [REQ-IDE-042](#req-ide-042-additive-company-extension-reconciliation).
- Package bytes, enablement, keybindings, snippets, extension storage, SecretStorage, Accounts, policy UI, and extra coordination are excluded.
- Whole-file newest-wins convergence follows the existing R2 bisync contract.

**Priority:** P1

**Dependencies:** [REQ-IDE-002](#req-ide-002-session-isolated-ide-not-bucket-stable), [REQ-IDE-005](#req-ide-005-selected-native-ide-agent), [REQ-IDE-010](#req-ide-010-pinned-ide-inventory-compatibility), [REQ-STOR-003](storage.md#req-stor-003-bidirectional-sync-every-15-minutes-with-manual-triggers)

**Verification:** Automated: [extension-persistence.test.ts](../../openvscode/agent-sidebar/test/extension-persistence.test.ts), [browser-ide-extensions.test.js](../../host/__tests__/browser-ide-extensions.test.js)

**Status:** Implemented

---

### REQ-IDE-062: User extension intent capture

**Intent:** Capture reflects the observed extension inventory, settings and explicit uninstalls within the bounded manifest.

**Applies To:** User

**Acceptance Criteria:**

1. Capture records canonical non-fixed identities with observed versions and platforms, subject to saved-pin protection in [REQ-IDE-037 AC6](#req-ide-037-lazy-extension-restoration). <!-- @impl: openvscode/agent-sidebar/src/extension-persistence.ts::captureExtensionManifest --> <!-- @impl: scripts/browser-ide-extensions.py::capture --> <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-016 AC4 + REQ-IDE-036 AC4+AC5+AC6 + REQ-IDE-038 AC5 + REQ-OPS-048 AC5: capture preserves state) --> <!-- @test: host/__tests__/browser-ide-extensions.test.js (REQ-IDE-016 AC4 + REQ-IDE-036 AC1+AC2+AC3+AC4+AC5+AC6: captures bounded extension registry without settings loss) --> <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-062 AC1: live capture saves a valid inventory whose handoff exceeds the manifest limit) --> <!-- @test: host/__tests__/browser-ide-extensions.test.js (REQ-IDE-062 AC1: reap saves a valid inventory whose handoff exceeds the manifest limit) -->
2. Final capture preserves bounded contributed settings recorded by the live editor, including a pending setting-only change at extension deactivation. <!-- @impl: openvscode/agent-sidebar/src/extension-persistence.ts::activateExtensionPersistence --> <!-- @impl: openvscode/agent-sidebar/src/welcome-extension.ts::deactivate --> <!-- @impl: scripts/browser-ide-extensions.py::capture --> <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-016 AC4 + REQ-IDE-036 AC4+AC5+AC6 + REQ-IDE-038 AC5 + REQ-OPS-048 AC5: capture preserves state) --> <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-036 AC5: setting-only changes flush during deactivation and restore) --> <!-- @test: openvscode/agent-sidebar/test/welcome-extension.test.ts (REQ-IDE-036 AC5: welcome deactivation flushes extension persistence) --> <!-- @test: host/__tests__/browser-ide-extensions.test.js (REQ-IDE-016 AC4 + REQ-IDE-036 AC1+AC2+AC3+AC4+AC5+AC6: captures bounded extension registry without settings loss) -->
3. Capture removes persisted intent after explicit uninstall evidence and keeps it removed across repeated live or reap capture while the same stale row and marker remain. A genuine reinstall can be recorded. A platform-specific marker cannot remove another platform’s pin. <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-062 AC3: live capture preserves a different platform until a version-wide uninstall) --> <!-- @test: host/__tests__/browser-ide-extensions.test.js (REQ-IDE-062 AC3: reap preserves a different platform until a version-wide uninstall) --> <!-- @impl: openvscode/agent-sidebar/src/extension-persistence.ts::captureExtensionManifest --> <!-- @impl: scripts/browser-ide-extensions.py::capture --> <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-016 AC4 + REQ-IDE-036 AC4+AC5+AC6 + REQ-IDE-038 AC5 + REQ-OPS-048 AC5: capture preserves state) --> <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-036 AC6: obsolete evidence removes a stale registry entry without platform metadata) --> <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-036 AC6 + REQ-IDE-038 AC1: obsolete evidence bypasses warning preflight and removes stale intent) --> <!-- @test: host/__tests__/browser-ide-extensions.test.js (REQ-IDE-016 AC4 + REQ-IDE-036 AC1+AC2+AC3+AC4+AC5+AC6: captures bounded extension registry without settings loss) --> <!-- @test: host/__tests__/browser-ide-extensions.test.js (REQ-IDE-062 AC3: repeated reap cannot resurrect platform-less obsolete intent, but reinstall can) -->

**Constraints:** Capture excludes fixed IDs, uses the disk registry plus bounded `.obsolete` markers as truth, and writes atomically. The local handoff has a separate 256 KiB limit; the persisted manifest remains capped at 64 KiB. <!-- @impl: openvscode/agent-sidebar/src/extension-persistence.ts::writeCaptureHandoff --> <!-- @impl: scripts/browser-ide-extensions.py::_read_capture_handoff --> <!-- @impl: openvscode/extension-persistence-policy.json::captureHandoffMaxBytes -->

**Priority:** P1

**Dependencies:** [REQ-IDE-036](#req-ide-036-persistent-user-managed-extensions)

**Verification:** Automated: [extension-persistence.test.ts](../../openvscode/agent-sidebar/test/extension-persistence.test.ts), [browser-ide-extensions.test.js](../../host/__tests__/browser-ide-extensions.test.js), [welcome-extension.test.ts](../../openvscode/agent-sidebar/test/welcome-extension.test.ts)

**Status:** Implemented

---

### REQ-IDE-037: Lazy extension restoration

**Intent:** Persisted user-extension intent restores after workbench startup without losing contributed settings or failed intent.

**Applies To:** User

**Acceptance Criteria:**

1. Restoration attempts each persisted extension version before any fallback. <!-- @impl: openvscode/agent-sidebar/src/extension-persistence.ts::restoreExtensionManifest --> <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-016 AC3 + REQ-IDE-037 AC1+AC3+AC4: restores exact versions, falls back once, and preserves failures) -->
2. Restoration limits simultaneous gallery installations to two. <!-- @impl: openvscode/agent-sidebar/src/extension-persistence.ts::restoreExtensionManifest --> <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-037 AC2: restores at most two missing extensions concurrently) -->
3. Only confirmed unavailability of the persisted version permits one gallery-selected fallback. <!-- @impl: openvscode/agent-sidebar/src/extension-persistence.ts::restoreExtensionManifest --> <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-016 AC3 + REQ-IDE-037 AC1+AC3+AC4: restores exact versions, falls back once, and preserves failures) -->
4. A failed restore preserves the saved pin while the conflicting registry row remains unchanged, including during live or reap capture. Other restoration work continues. <!-- @impl: openvscode/agent-sidebar/src/extension-persistence.ts::restoreExtensionManifest --> <!-- @impl: openvscode/agent-sidebar/src/extension-persistence.ts::activateExtensionPersistence --> <!-- @impl: openvscode/agent-sidebar/src/extension-persistence.ts::captureExtensionManifest --> <!-- @impl: scripts/browser-ide-extensions.py::capture --> <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-016 AC3 + REQ-IDE-037 AC1+AC3+AC4: restores exact versions, falls back once, and preserves failures) --> <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-037 AC4: an unchanged registry row cannot replace a failed pin during live or reap capture) --> <!-- @test: host/__tests__/browser-ide-extensions.test.js (REQ-IDE-037 AC4: reap preserves a pending pin until the conflicting registry row changes) -->
5. Contributed global settings restore only after their extensions have registered configuration keys. <!-- @impl: openvscode/agent-sidebar/src/extension-persistence.ts::restoreExtensionManifest --> <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-037 AC5: contributed settings restore after their missing extension registers) -->
6. Live and reap preserve a conflicting saved version until a changed registry row or verified fallback resolves the conflict. Uninstall follows [REQ-IDE-062 AC3](#req-ide-062-user-extension-intent-capture). <!-- @impl: openvscode/agent-sidebar/src/extension-persistence.ts::restoreExtensionManifest --> <!-- @impl: openvscode/agent-sidebar/src/extension-persistence.ts::captureExtensionManifest --> <!-- @impl: scripts/browser-ide-extensions.py::capture --> <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-037: capture preserves a conflicting pin after a readable handoff rejects the restore write) --> <!-- @test: host/__tests__/browser-ide-extensions.test.js (REQ-IDE-037: reap preserves an unverified conflict and captures a subsequent registry change) --> <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-037 AC6: %s capture saves an upgrade from a verified row without an obsolete marker) --> <!-- @test: host/__tests__/browser-ide-extensions.test.js (REQ-IDE-037 AC6: reap captures a verified upgrade without an obsolete marker) --> <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-037 AC3: %s capture saves the successful fallback for an initially absent extension) -->
7. A failed capture-handoff read or write is reported without blocking independent installs or settings restoration. <!-- @impl: openvscode/agent-sidebar/src/extension-persistence.ts::restoreExtensionManifest --> <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-037 AC7: reports a failed final capture handoff write and still restores independent settings) --> <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-037 AC6/AC7: bad capture handoff preserves ambiguous pins and restores independent intent) -->

**Constraints:**

- Restoration runs only from the built-in welcome extension after `onStartupFinished`; gallery latency never delays code-server readiness.
- Restore performs no retry loop beyond the single fallback in AC3.
- code-server alone resolves target platforms.

**Priority:** P1

**Dependencies:** [REQ-IDE-005](#req-ide-005-selected-native-ide-agent), [REQ-IDE-016](#req-ide-016-bounded-ide-state-capture-and-restore-ordering), [REQ-IDE-036](#req-ide-036-persistent-user-managed-extensions)

**Verification:** Automated: [extension-persistence.test.ts](../../openvscode/agent-sidebar/test/extension-persistence.test.ts), [browser-ide-extensions.test.js](../../host/__tests__/browser-ide-extensions.test.js)

**Status:** Implemented

---

### REQ-IDE-038: Extension warning acknowledgement

**Intent:** Before first persisting user-extension intent or applying a manifest-driven restore, the user accepts its root-capable security boundary. That acknowledgement is durable and not repeatedly requested; it does not govern native activation of already-installed code.

**Applies To:** User

**Acceptance Criteria:**

1. The first capture that would persist a user extension requires an accepted warning before writing that identity. <!-- @impl: openvscode/agent-sidebar/src/extension-persistence.ts::captureExtensionManifest --> <!-- @impl: scripts/browser-ide-extensions.py::capture --> <!-- @test: host/__tests__/browser-ide-extensions.test.js (REQ-IDE-038 AC1: an absent manifest awaits security acknowledgement) --> <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-038 AC1+AC4: capture warns once before the first persisted user extension) --> <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-038 AC1: declining a scheduled warning does not prompt again during capture) --> <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-036 AC6 + REQ-IDE-038 AC1: obsolete evidence bypasses warning preflight and removes stale intent) -->
2. Manifest-driven user-extension installation and contributed-settings restoration require acceptance of the root-capable-code warning. <!-- @impl: openvscode/agent-sidebar/src/extension-persistence.ts::restoreExtensionManifest --> <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-038 AC2+AC3: restore warns before execution and never repeats an accepted warning) --> <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-038 AC2: preinstalled restore waits for acknowledgement before applying contributed settings) -->
3. A later restore does not repeat an accepted warning. <!-- @impl: openvscode/agent-sidebar/src/extension-persistence.ts::restoreExtensionManifest --> <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-038 AC2+AC3: restore warns before execution and never repeats an accepted warning) -->
4. A later capture does not repeat an accepted warning. <!-- @impl: openvscode/agent-sidebar/src/extension-persistence.ts::captureExtensionManifest --> <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-038 AC1+AC4: capture warns once before the first persisted user extension) -->
5. Removing the final persisted extension does not clear the accepted warning. <!-- @impl: openvscode/agent-sidebar/src/extension-persistence.ts::captureExtensionManifest --> <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-016 AC4 + REQ-IDE-036 AC4+AC5+AC6 + REQ-IDE-038 AC5 + REQ-OPS-048 AC5: capture preserves state) -->
6. A fresh activation does not repeat an accepted warning. <!-- @impl: openvscode/agent-sidebar/src/extension-persistence.ts::activateExtensionPersistence --> <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-038 AC6: fresh activations do not repeat an acknowledged warning) -->

**Constraints:**

- The durable `securityWarningShown` field records acknowledgement but grants no additional extension capability.
- Declining or failing the warning preserves the manifest unchanged and performs no manifest-driven installation or contributed-settings application.
- Already-installed code follows native IDE activation and enablement; this warning does not gate that execution.
- The warning states that extensions execute root-capable code and that contributed global settings are synchronized.

**Priority:** P1

**Dependencies:** [REQ-IDE-036](#req-ide-036-persistent-user-managed-extensions)

**Verification:** Automated: [browser-ide-extensions.test.js](../../host/__tests__/browser-ide-extensions.test.js), [extension-persistence.test.ts](../../openvscode/agent-sidebar/test/extension-persistence.test.ts)

**Status:** Implemented

---

### REQ-IDE-039: Codeflare Browser IDE branding

**Intent:** The Browser IDE consistently identifies its product and owned agent surfaces as Codeflare through supported host and packaged-extension seams.

**Applies To:** User

**Acceptance Criteria:**

1. Browser IDE product-name surfaces identify the editor as Codeflare. <!-- @impl: entrypoint.sh::_openvscode_launch_once --> <!-- @test: host/__tests__/entrypoint-openvscode.test.js (REQ-IDE-039 AC1 / REQ-OPS-048 AC4: code-server uses protected data and extension roots) -->
2. The Pi Chat participant uses the Codeflare brand icon. <!-- @impl: openvscode/agent-sidebar/src/extension.ts::activate --> <!-- @test: openvscode/agent-sidebar/test/activation.test.ts (REQ-IDE-039 AC2: native Pi registers the Codeflare brand icon) -->
3. The welcome panel uses the Codeflare brand icon. <!-- @impl: openvscode/agent-sidebar/src/welcome-extension.ts::activate --> <!-- @test: openvscode/agent-sidebar/test/welcome-extension.test.ts (REQ-IDE-039 AC3: welcome panel uses the Codeflare brand icon) -->
4. The packaged Browser IDE brand icon matches the established product icon. <!-- @impl: Dockerfile::COPY openvscode/agent-sidebar/media/ --> <!-- @test: openvscode/agent-sidebar/test/packaging.test.ts (REQ-IDE-039 AC4: packaged brand icon matches the product icon) -->

**Constraints:**

- Branding uses existing code-server options and packaged extension media without patching Code OSS.

**Priority:** P2

**Dependencies:** [REQ-IDE-001](#req-ide-001-per-session-browser-ide-served-through-the-worker-proxy), [REQ-IDE-005](#req-ide-005-selected-native-ide-agent), [REQ-IDE-024](#req-ide-024-codeflare-browser-ide-welcome)

**Verification:** Automated: [entrypoint-openvscode.test.js](../../host/__tests__/entrypoint-openvscode.test.js), [activation.test.ts](../../openvscode/agent-sidebar/test/activation.test.ts), [packaging.test.ts](../../openvscode/agent-sidebar/test/packaging.test.ts), [welcome-extension.test.ts](../../openvscode/agent-sidebar/test/welcome-extension.test.ts)

**Status:** Implemented

---

### REQ-IDE-040: User-extension allowance policy

**Intent:** Every Browser IDE inventory prepares and reapplies one managed User-setting allowance for user extensions.

**Applies To:** User

**Acceptance Criteria:**

1. Every Browser IDE inventory receives the managed wildcard user-extension allowance. <!-- @impl: openvscode/claude/managed-settings.mjs::buildBaseOpenVscodeSettings --> <!-- @test: openvscode/claude/test/managed-settings.test.mjs (REQ-IDE-040 AC1: every inventory applies the managed user-extension allowance) -->
2. Profile preparation replaces a stale user value with that managed allowance. <!-- @impl: openvscode/claude/prepare-sidebar-config.mjs::prepareBaseOpenVscodeSettings --> <!-- @test: openvscode/claude/test/prepare-sidebar-config.test.mjs (REQ-IDE-002 AC7 + REQ-IDE-016 AC2 + REQ-IDE-040 AC2: settings preparation preserves safe UI preferences but replaces stale managed inventory settings) -->

**Constraints:** Fresh installs and lazy restoration share the prepared allowance: wildcard and fixed Codeflare entries, plus verified company IDs under [REQ-IDE-042](#req-ide-042-additive-company-extension-reconciliation). Codeflare does not own or bypass a stricter code-server operator policy.

**Priority:** P1

**Dependencies:** [REQ-IDE-009](#req-ide-009-frictionless-workspace-open-for-every-ide-agent), [REQ-IDE-036](#req-ide-036-persistent-user-managed-extensions), [REQ-IDE-037](#req-ide-037-lazy-extension-restoration)

**Verification:** Automated: [managed-settings.test.mjs](../../openvscode/claude/test/managed-settings.test.mjs), [prepare-sidebar-config.test.mjs](../../openvscode/claude/test/prepare-sidebar-config.test.mjs)

**Status:** Implemented

---

### REQ-IDE-041: Native Chat coordinate representation

**Intent:** Pi receives editor positions in the coordinate system consumed by each native Chat surface.

**Applies To:** User

**Acceptance Criteria:**

1. Panel Chat exposes the invoking selection to Pi as one-based human-readable positions. <!-- @impl: openvscode/agent-sidebar/src/pi/vscode-native-chat.ts::snapshotActiveEditor --> <!-- @test: openvscode/agent-sidebar/test/vscode-native-chat.test.ts (REQ-IDE-006 AC1 + REQ-IDE-041 AC1: native host collection captures one-based panel selection and rejects a symlink escape) -->
2. Editor Inline Chat exposes the invoking selection and whole range to Pi in the same zero-based UTF-16 coordinate system required by edit proposals. <!-- @impl: openvscode/agent-sidebar/src/extension.ts::activate --> <!-- @impl: openvscode/agent-sidebar/src/pi/vscode-native-chat.ts::snapshotActiveEditor --> <!-- @test: openvscode/agent-sidebar/test/activation.test.ts (REQ-IDE-020 + REQ-IDE-026 + REQ-IDE-029 + REQ-IDE-033 + REQ-IDE-034: inline edits stay bound to the invoking host document) -->

**Constraints:** Coordinate representation differs only at the surface boundary; edit-envelope and document-range validation remain owned by [REQ-IDE-026](#req-ide-026-native-inline-chat-edit-validation).

**Priority:** P1

**Dependencies:** [REQ-IDE-005](#req-ide-005-selected-native-ide-agent), [REQ-IDE-060](#req-ide-060-native-editor-context), [REQ-IDE-026](#req-ide-026-native-inline-chat-edit-validation)

**Verification:** Automated: [Panel coordinates](../../openvscode/agent-sidebar/test/vscode-native-chat.test.ts), [Inline coordinates](../../openvscode/agent-sidebar/test/activation.test.ts)

**Status:** Implemented

---

### REQ-IDE-042: Additive company extension reconciliation

**Intent:** Company extension requirements coexist with personal extension installation and persistence.

**Applies To:** User

**Acceptance Criteria:**

1. Restored company requirements apply only when their release identity and exact manifest digest match Worker-applied state. <!-- @impl: openvscode/claude/prepare-sidebar-config.mjs::loadManagedExtensions --> <!-- @impl: openvscode/agent-sidebar/src/extension-persistence.ts::loadManagedExtensions --> <!-- @impl: scripts/browser-ide-extensions.py::_read_managed_extension_ids --> <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-042 AC1: a company manifest from another release is rejected before download) --> <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-042 AC1 + REQ-IDE-045 AC7: changed company manifest bytes are rejected with the exact remediation warning) --> <!-- @test: host/__tests__/browser-ide-extensions.test.js (REQ-IDE-042 AC1: generation-reap capture rejects changed managed manifest bytes) --> <!-- @test: host/__tests__/browser-ide-extensions.test.js (REQ-IDE-042 AC1: reap capture refuses incomplete active company identity) -->
2. Managed settings retain personal allowance while adding company identities. <!-- @impl: openvscode/claude/managed-settings.mjs::buildBaseOpenVscodeSettings --> <!-- @test: openvscode/claude/test/managed-settings.test.mjs (REQ-IDE-042 AC2: company extension identities extend the personal allowance map) -->
3. Personal exact-version restoration remains active after company reconciliation. <!-- @impl: openvscode/agent-sidebar/src/extension-persistence.ts::restoreExtensionManifest --> <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-045 AC1 + REQ-IDE-042 AC3+AC4: company reconciliation precedes personal restore and capture) -->
4. TypeScript capture remains active after company reconciliation. <!-- @impl: openvscode/agent-sidebar/src/extension-persistence.ts::captureExtensionManifest --> <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-042 AC4+AC6: live capture excludes company-only installs from personal intent) -->
5. Generation-reap capture remains active after company reconciliation. <!-- @impl: scripts/browser-ide-extensions.py::capture --> <!-- @impl: scripts/browser-ide-extensions.py::_read_managed_extension_ids --> <!-- @test: host/__tests__/browser-ide-extensions.test.js (REQ-IDE-042 AC5: generation-reap capture preserves prior intent but never creates it solely from company installs) --> <!-- @test: host/__tests__/browser-ide-extensions.test.js (REQ-IDE-042 AC5: disabled curation and a verified empty release permit personal reap capture) -->
6. Company-only installations never become personal saved intent. <!-- @impl: openvscode/agent-sidebar/src/extension-persistence.ts::captureExtensionManifest --> <!-- @impl: scripts/browser-ide-extensions.py::capture --> <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-042 AC4+AC6: live capture excludes company-only installs from personal intent) -->
7. Personal intent for an extension removed from the company manifest is restored only after its company uninstall succeeds. <!-- @impl: openvscode/agent-sidebar/src/extension-persistence.ts::reconcileCompanyExtensions --> <!-- @impl: openvscode/agent-sidebar/src/extension-persistence.ts::restoreExtensionManifest --> <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-042 AC7: removed company extensions are uninstalled before personal intent is restored) --> <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-042 AC7: failed company removal blocks personal restoration until retry succeeds) -->

**Constraints:**

- Company extension bytes remain session-local and never enter R2.
- The first release pins `cherryMarkdownPublisher.cherry-markdown@0.3.1081718`.
- Existing fixed Pi and Claude inventories remain immutable.

**Priority:** P1

**Dependencies:** [REQ-IDE-036](#req-ide-036-persistent-user-managed-extensions), [REQ-IDE-037](#req-ide-037-lazy-extension-restoration), [REQ-IDE-040](#req-ide-040-user-extension-allowance-policy), [REQ-AGENT-147](agents.md#req-agent-147-signed-managed-agent-configuration-releases), [REQ-STOR-020](storage.md#req-stor-020-managed-environment-reconciliation), [REQ-STOR-024](storage.md#req-stor-024-managed-release-application)

**Verification:** Automated: [browser-ide-extensions.test.js](../../host/__tests__/browser-ide-extensions.test.js), [extension-persistence.test.ts](../../openvscode/agent-sidebar/test/extension-persistence.test.ts), [managed-settings.test.mjs](../../openvscode/claude/test/managed-settings.test.mjs)

**Status:** Implemented

---

### REQ-IDE-043: Native Pi provider history isolation

**Intent:** Native Pi Panel Chat receives only the visible conversation history needed for the current panel turn.

**Applies To:** User

**Acceptance Criteria:**

1. A cold or replacement panel turn receives bounded visible history from the requesting Chat surface. <!-- @impl: openvscode/agent-sidebar/src/pi/native-chat.ts::NativePiRuntime --> <!-- @impl: openvscode/agent-sidebar/src/pi/native-chat.ts::buildNativePiPrompt --> <!-- @test: openvscode/agent-sidebar/test/native-chat.test.ts (REQ-IDE-006: replacement Pi hydrates from the requesting Chat surface history) -->
2. A warm panel turn omits visible history already retained by the shared Pi conversation. <!-- @impl: openvscode/agent-sidebar/src/pi/native-chat.ts::NativePiRuntime --> <!-- @impl: openvscode/agent-sidebar/src/pi/native-chat.ts::buildNativePiPrompt --> <!-- @test: openvscode/agent-sidebar/test/native-chat.test.ts (REQ-IDE-006: warm turns omit visible history already held by the shared Pi conversation) -->

**Constraints:** Provider-history filtering does not mutate the stored shared Pi conversation or import terminal Pi history.

**Priority:** P1

**Dependencies:** [REQ-IDE-006](#req-ide-006-ide-conversation-context-and-credential-isolation), [REQ-IDE-025](#req-ide-025-shared-ide-pi-surface-isolation)

**Verification:** Automated: [native-chat.test.ts](../../openvscode/agent-sidebar/test/native-chat.test.ts)

**Status:** Implemented

---

### REQ-IDE-058: Native Pi Inline history isolation

**Intent:** An Inline request supplies its current turn without exposing stored Panel Chat history.

**Applies To:** User

**Acceptance Criteria:**

1. An Inline provider request excludes stored panel history. <!-- @impl: openvscode/agent-sidebar/src/pi/native-chat.ts::buildNativePiPrompt --> <!-- @test: openvscode/agent-sidebar/test/native-chat.test.ts (REQ-IDE-025: a cold Inline turn omits panel history from its embedded editor context) -->
2. An Inline provider request retains its complete current-turn suffix. <!-- @impl: preseed/agents/pi/extensions/inline-edit.ts::registerInlineEditMode --> <!-- @test: host/__tests__/pi-inline-edit-mode.test.js (REQ-IDE-025: inline result mode isolates provider tools and context then restores panel tools) -->

**Constraints:** Provider-history filtering does not mutate the stored shared Pi conversation or import terminal Pi history.

**Priority:** P1

**Dependencies:** [REQ-IDE-006](#req-ide-006-ide-conversation-context-and-credential-isolation), [REQ-IDE-025](#req-ide-025-shared-ide-pi-surface-isolation)

**Verification:** Automated: [native-chat.test.ts](../../openvscode/agent-sidebar/test/native-chat.test.ts), [pi-inline-edit-mode.test.js](../../host/__tests__/pi-inline-edit-mode.test.js)

**Status:** Implemented

---

### REQ-IDE-044: Exact company VSIX verification

**Intent:** Every required company extension installs only from the exact release-approved package bytes.

**Applies To:** User

**Acceptance Criteria:**

1. The IDE accepts only the signed exact Open VSX download URL. <!-- @impl: openvscode/agent-sidebar/src/extension-persistence.ts::loadManagedExtensions --> <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-044 AC1: unsigned company download URLs are rejected before download) -->
2. Acquisition follows only the fixed release-approved redirect policy. <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-044 AC2: rejects ${label} in a company redirect before fetching it) --> <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-044 AC2: rejects a company redirect with ${mode}) --> <!-- @impl: openvscode/agent-sidebar/src/extension-persistence.ts::validateCompanyRedirect --> <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-044 AC2+AC4+AC5 + REQ-IDE-046 AC3: invalid bytes install nothing and clean every temporary directory) -->
3. Every company extension record carries an exact semantic version. <!-- @impl: openvscode/agent-sidebar/src/extension-persistence.ts::loadManagedExtensions --> <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-044 AC3: non-semantic company versions are rejected before download) -->
4. Downloaded bytes match the signed declared size. <!-- @impl: openvscode/agent-sidebar/src/extension-persistence.ts::downloadCompanyExtension --> <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-044 AC2+AC4+AC5 + REQ-IDE-046 AC3: invalid bytes install nothing and clean every temporary directory) -->
5. Downloaded bytes match the signed digest. <!-- @impl: openvscode/agent-sidebar/src/extension-persistence.ts::downloadCompanyExtension --> <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-044 AC2+AC4+AC5 + REQ-IDE-046 AC3: invalid bytes install nothing and clean every temporary directory) -->
6. Signed package identity and dependency closure come from the verified release record. <!-- @impl: scripts/agent-seed-release.mjs::measureExtensionRecord --> <!-- @impl: openvscode/agent-sidebar/src/extension-persistence.ts::loadManagedExtensions --> <!-- @test: host/__tests__/agent-seed-release.test.js (REQ-AGENT-147 AC5: measures exact extension identity and bytes) --> <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-044 AC6 + REQ-IDE-045 AC3: exact dependencies install without gallery fallback) -->
7. A matching registry identity is reinstalled from verified bytes rather than trusted as sufficient evidence. <!-- @impl: openvscode/agent-sidebar/src/extension-persistence.ts::reconcileCompanyExtensions --> <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-044 AC7: a matching registry identity is reinstalled from exact signed bytes) -->

**Constraints:** Invalid packages install nothing.

**Priority:** P1

**Dependencies:** [REQ-IDE-042](#req-ide-042-additive-company-extension-reconciliation), [REQ-AGENT-147](agents.md#req-agent-147-signed-managed-agent-configuration-releases)

**Verification:** Automated: [agent-seed-release.test.js](../../host/__tests__/agent-seed-release.test.js), [extension-persistence.test.ts](../../openvscode/agent-sidebar/test/extension-persistence.test.ts)

**Status:** Implemented

---

### REQ-IDE-045: Company extension reconciliation orchestration

**Intent:** Company reconciliation remains lazy, bounded, and isolated from IDE readiness.

**Applies To:** User

**Acceptance Criteria:**

1. After workbench readiness, company reconciliation precedes personal restore. <!-- @impl: openvscode/agent-sidebar/src/extension-persistence.ts::activateExtensionPersistence --> <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-045 AC1 + REQ-IDE-042 AC3+AC4: company reconciliation precedes personal restore and capture) -->
2. Company reconciliation does not delay initial IDE readiness. <!-- @impl: openvscode/agent-sidebar/src/welcome-extension.ts::activate --> <!-- @test: openvscode/agent-sidebar/test/welcome-extension.test.ts (REQ-IDE-042 AC2 + REQ-IDE-045 AC2: company reconciliation stays lazy and cannot delay the ready workbench) -->
3. Company reconciliation never falls back to a gallery identity or latest version. <!-- @impl: openvscode/agent-sidebar/src/extension-persistence.ts::reconcileCompanyExtensions --> <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-044 AC6 + REQ-IDE-045 AC3: exact dependencies install without gallery fallback) -->
4. Company extension installation uses fixed bounded concurrency. <!-- @impl: openvscode/agent-sidebar/src/extension-persistence.ts::reconcileCompanyExtensions --> <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-045 AC4+AC5: company failures remain bounded and do not block the workbench) -->
5. One company extension failure reports one bounded warning while the IDE and remaining installations continue. <!-- @test: openvscode/agent-sidebar/test/welcome-persistence.test.ts (REQ-IDE-045 AC5: real welcome actions continue during a pending company install and after its failure) --> <!-- @impl: openvscode/agent-sidebar/src/extension-persistence.ts::reconcileCompanyExtensions --> <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-045 AC4+AC5: company failures remain bounded and do not block the workbench) -->
6. Incomplete active release identity or an absent or unverifiable active manifest prevents company mutation and personal capture. A verified empty manifest remains a valid company removal instruction. <!-- @impl: openvscode/agent-sidebar/src/extension-persistence.ts::reconcileCompanyExtensions --> <!-- @impl: openvscode/agent-sidebar/src/extension-persistence.ts::loadManagedExtensions --> <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-045 AC6: a missing active-release manifest preserves prior company extensions) --> <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-045 AC6: manifest failure preserves company ownership while unrelated personal restore continues) --> <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-045 AC6: incomplete active release %s cannot uninstall or rewrite intent) -->
7. Manifest verification failure shows the Settings remediation warning. <!-- @impl: openvscode/agent-sidebar/src/extension-persistence.ts::reconcileCompanyExtensions --> <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-042 AC1 + REQ-IDE-045 AC7: changed company manifest bytes are rejected with the exact remediation warning) -->

**Constraints:** Reconciliation starts only after workbench readiness.

**Priority:** P1

**Dependencies:** [REQ-IDE-042](#req-ide-042-additive-company-extension-reconciliation), [REQ-IDE-044](#req-ide-044-exact-company-vsix-verification)

**Verification:** Automated: [extension-persistence.test.ts](../../openvscode/agent-sidebar/test/extension-persistence.test.ts), [welcome-extension.test.ts](../../openvscode/agent-sidebar/test/welcome-extension.test.ts), [welcome-persistence.test.ts](../../openvscode/agent-sidebar/test/welcome-persistence.test.ts)

**Status:** Implemented

---

### REQ-IDE-046: Session-local company VSIX installation

**Intent:** Verified company package bytes remain temporary installation inputs rather than durable user state.

**Applies To:** User

**Acceptance Criteria:**

1. The company VSIX installs only in the current session without synchronizing its bytes or installation intent. <!-- @impl: openvscode/agent-sidebar/src/extension-persistence.ts::installCompanyExtension --> <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-046 AC1+AC2: exact company VSIX installs from a deleted temporary file) -->
2. Successful installation removes the temporary package bytes. <!-- @impl: openvscode/agent-sidebar/src/extension-persistence.ts::installCompanyExtension --> <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-046 AC1+AC2: exact company VSIX installs from a deleted temporary file) -->
3. Failed installation removes the temporary package bytes. <!-- @impl: openvscode/agent-sidebar/src/extension-persistence.ts::installCompanyExtension --> <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-046 AC3: failed company installation removes the temporary VSIX) -->

**Constraints:** Package bytes never enter user R2 or persisted extension intent.

**Priority:** P1

**Dependencies:** [REQ-IDE-044](#req-ide-044-exact-company-vsix-verification)

**Verification:** Automated: [extension-persistence.test.ts](../../openvscode/agent-sidebar/test/extension-persistence.test.ts)

**Status:** Implemented

---

### REQ-IDE-047: Bash-first Browser IDE terminals

**Intent:** A Browser IDE terminal defaults to plain Bash for a Terminal workspace and to the session's configured agent for a VS Code workspace, while both profiles remain available.

**Applies To:** User

**Acceptance Criteria:**

1. Every Browser IDE inventory sets the Linux integrated-terminal default profile to `Bash` for a Terminal workspace and `Codeflare Session Agent` for a VS Code workspace. <!-- @test: openvscode/claude/test/managed-settings.test.mjs (REQ-IDE-047: terminal workspaces default to Bash and keep the session agent selectable) --> <!-- @impl: openvscode/claude/managed-settings.mjs::buildBaseOpenVscodeSettings --> <!-- @test: openvscode/claude/test/managed-settings.test.mjs (REQ-IDE-047: VS Code workspaces default every inventory to the session agent profile) -->
2. Opening the `Bash` profile starts a login shell without automatically starting the configured agent. <!-- @impl: openvscode/claude/managed-settings.mjs::buildBaseOpenVscodeSettings --> <!-- @impl: entrypoint.sh::configure_tab_autostart --> <!-- @test: openvscode/claude/test/managed-settings.test.mjs (REQ-IDE-047: terminal workspaces default to Bash and keep the session agent selectable) -->
3. Opening the separate `Codeflare Session Agent` profile starts a login shell and retains configured-agent autostart. <!-- @impl: openvscode/claude/managed-settings.mjs::buildBaseOpenVscodeSettings --> <!-- @impl: openvscode/agent-sidebar/src/welcome-extension.ts::activate --> <!-- @test: openvscode/claude/test/managed-settings.test.mjs (REQ-IDE-047: terminal workspaces default to Bash and keep the session agent selectable) --> <!-- @test: openvscode/agent-sidebar/test/welcome-extension.test.ts (REQ-IDE-048 AC4: reconnect creates exactly one managed session-agent terminal) -->
4. Both terminal settings are managed for Pi, Claude, and unsupported IDE inventories so restored user settings cannot silently retain the former default. <!-- @impl: openvscode/claude/managed-settings.mjs::MANAGED_OPENVSCODE_SETTING_KEYS --> <!-- @test: openvscode/claude/test/managed-settings.test.mjs (REQ-IDE-047: terminal workspaces default to Bash and keep the session agent selectable) -->
5. The profile menu omits the auto-detected lowercase `bash` duplicate without suppressing unrelated detected profiles. <!-- @impl: openvscode/claude/managed-settings.mjs::buildBaseOpenVscodeSettings --> <!-- @test: openvscode/claude/test/managed-settings.test.mjs (REQ-IDE-047: managed profiles suppress only the duplicate detected bash) -->
6. A VS Code workspace automatically creates at most one `Codeflare Session Agent` terminal per container across window activations and code-server generations. Hydration reuses the existing terminal; an atomic container claim limits creation to the first window without one. <!-- @impl: openvscode/agent-sidebar/src/welcome-extension.ts::activate --> <!-- @test: openvscode/agent-sidebar/test/welcome-extension.test.ts (REQ-IDE-048 AC4: restored terminal hydration wins before activation creates a replacement) --> <!-- @test: openvscode/agent-sidebar/test/welcome-extension.test.ts (REQ-IDE-048 AC4: reconnect creates exactly one managed session-agent terminal) --> <!-- @test: openvscode/agent-sidebar/test/welcome-extension.test.ts (REQ-IDE-048 AC4: separate browser windows and server generations share one container-scoped terminal claim) -->
7. A Terminal workbench creates no agent terminal automatically. <!-- @impl: openvscode/agent-sidebar/src/welcome-extension.ts::activate --> <!-- @test: openvscode/agent-sidebar/test/welcome-extension.test.ts (REQ-IDE-048 AC6: non-VS Code workspaces never create or focus an agent terminal) -->

**Constraints:** Both profiles reuse the managed login shell. In a managed Code/Vibe workspace, explicitly opening the agent profile launches Pi independently of the primary writer and its bound transcript. <!-- @impl: entrypoint.sh::configure_tab_autostart --> <!-- @test: host/__tests__/entrypoint-tab-autostart.test.js (REQ-IDE-047 AC3: the named IDE profile opens independent Pi in a managed ${surface} workspace) -->

**Priority:** P1

**Dependencies:** [REQ-TERM-005](terminal.md#req-term-005-tab-1-auto-starts-the-configured-agent)

**Verification:** Automated: [welcome-extension.test.ts](../../openvscode/agent-sidebar/test/welcome-extension.test.ts), [managed-settings.test.mjs](../../openvscode/claude/test/managed-settings.test.mjs), [Integrated profile launch](../../host/__tests__/entrypoint-tab-autostart.test.js)

**Status:** Implemented

---

### REQ-IDE-048: Default workspace and dashboard-owned VS Code sessions

**Intent:** Advanced users can choose the workspace used by future sessions while each created session keeps one stable, surface-specific lifecycle.

**Applies To:** User

**Acceptance Criteria:**

1. Without an explicit eligible Pi surface choice, a new session snapshots the user's entitled default workspace; missing, invalid, or no-longer-entitled values resolve to Terminal. <!-- @impl: src/routes/preferences.ts::app --> <!-- @impl: src/routes/session/crud.ts::app --> <!-- @test: src/__tests__/routes/preferences.test.ts (REQ-IDE-048 AC1: resets VS Code default atomically when switching to Standard) --> <!-- @test: src/__tests__/routes/session-workspace.test.ts (REQ-IDE-048 AC1: immutable session workspace snapshot) -->
2. A VS Code session remains dashboard-owned during creation, startup, selection, cloning, and deep links; it does not enter terminal routes, open terminal WebSockets, or join terminal MultiView. <!-- @impl: web-ui/src/components/Layout.tsx::openSessionWorkspace --> <!-- @impl: web-ui/src/stores/terminal-workspace.ts::isTerminalSession --> <!-- @impl: web-ui/src/stores/session.ts::loadSessions --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (REQ-IDE-048 AC2: dashboard selection keeps a running VS Code session dashboard-owned) --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (REQ-IDE-048 AC2: creating a VS Code session leaves terminal view and starts on dashboard) --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (normalizes a VS Code session deep link to the dashboard without terminal or popup ownership) --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (REQ-IDE-048 AC2: starts a cloned VS Code session without activating terminal ownership) --> <!-- @test: web-ui/src/__tests__/components/TerminalArea.test.tsx (does not give a VS Code active session terminal workspace or WebSocket ownership) --> <!-- @test: web-ui/src/__tests__/stores/terminal-workspace.test.ts (keeps missing workspace terminal-compatible but excludes VS Code during validation and creation) -->
3. After container initialization, a VS Code session creates no host terminal or Herdr runtime; a Terminal session prewarms its immutable classic primary PTY or sole outer Herdr client. <!-- @impl: src/container/container-env.ts::buildEnvVars --> <!-- @impl: host/src/workspace-readiness.ts::startWorkspaceServices --> <!-- @test: src/__tests__/container/container-env.test.ts (REQ-IDE-048 AC3: emits the immutable session workspace) --> <!-- @test: host/__tests__/workspace-readiness.test.js (REQ-IDE-048 AC3: host startup composition) -->
4. Whenever workspace selection is available, its settings header displays a visible file-tree marker. <!-- @impl: web-ui/src/components/settings/SessionSection.tsx::SessionSection --> <!-- @test: web-ui/src/__tests__/components/settings/SessionSection.test.tsx (default workspace selection) -->
5. With VS Code selected, Dashboard **New Session** starts Pi directly if the loaded allowlist permits it. Otherwise, it keeps the filtered picker. Existing creation limits still apply. <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-IDE-048: New Session starts Pi directly in VS Code unless at the session limit (%s)) --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-IDE-048: keeps the filtered VS Code picker without verified Pi (%j)) -->

**Constraints:**

- Historical sessions and absent workspace fields resolve to Terminal.
- New complete D1 session records persist an explicit `terminal` or `vscode` workspace snapshot; historical missing fields normalize to Terminal. [REQ-SESSION-001](session-lifecycle.md#req-session-001-session-creation-with-name-and-agent-type) AC4 owns existing-session immutability.
- A caller cannot supply a workspace stamp.
- The server resolves eligible Pi surface choices under [REQ-AGENT-272](agents.md#req-agent-272-pi-chat-and-terminal-transcript-handoff) without altering an existing VS Code workspace.

**Priority:** P1

**Dependencies:** [REQ-IDE-003](#req-ide-003-ide-lifecycle-and-availability), [REQ-IDE-047](#req-ide-047-bash-first-browser-ide-terminals), [REQ-SESSION-001](session-lifecycle.md#req-session-001-session-creation-with-name-and-agent-type), [REQ-AGENT-004](agents.md#req-agent-004-two-session-modes-standard-and-pro)

**Verification:** Automated: [Dashboard.test.tsx](../../web-ui/src/__tests__/components/Dashboard.test.tsx), [preferences.test.ts](../../src/__tests__/routes/preferences.test.ts), [session-workspace.test.ts](../../src/__tests__/routes/session-workspace.test.ts), [Layout.test.tsx](../../web-ui/src/__tests__/components/Layout.test.tsx), [session.test.ts](../../web-ui/src/__tests__/stores/session.test.ts), [TerminalArea.test.tsx](../../web-ui/src/__tests__/components/TerminalArea.test.tsx), [terminal-workspace.test.ts](../../web-ui/src/__tests__/stores/terminal-workspace.test.ts), [container-env.test.ts](../../src/__tests__/container/container-env.test.ts), [workspace-readiness.test.js](../../host/__tests__/workspace-readiness.test.js), [SessionSection.test.tsx](../../web-ui/src/__tests__/components/settings/SessionSection.test.tsx)

**Status:** Implemented

---

### REQ-IDE-049: Dashboard VS Code startup and recovery

**Intent:** A dashboard-owned VS Code session exposes explicit startup and recovery actions without entering terminal ownership.

**Applies To:** User

**Acceptance Criteria:**

1. Selecting a stopped VS Code session card starts it while keeping the user on the dashboard. <!-- @impl: src/routes/container/lifecycle.ts::startOrRestartContainer --> <!-- @impl: web-ui/src/components/Dashboard.tsx::handleSessionSelect --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-IDE-049 AC1 / REQ-IDE-054 AC1: starts a stopped VS Code session from the whole card) --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (REQ-IDE-049 AC1: explicit stopped-session start stays dashboard-owned for VS Code) -->
2. A readiness failure preserves card-based Retry plus Stop and Delete actions. <!-- @impl: web-ui/src/components/Dashboard.tsx::handleSessionSelect --> <!-- @impl: src/routes/container/status.ts::app --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-IDE-049 AC2: editor failure exposes Retry plus Stop and Delete operations) --> <!-- @test: src/__tests__/routes/container-status.test.ts (REQ-IDE-049 AC2: surfaces bounded editor warm-up failure with retry guidance) -->
3. Retry re-enters initialization with progress while the next editor probe runs; the prior error indicator persists until readiness succeeds. <!-- @impl: web-ui/src/components/SessionStatCard.tsx::SessionStatCard --> <!-- @impl: web-ui/src/stores/session.ts::startSession --> <!-- @test: web-ui/src/__tests__/components/ide-readiness-lifecycle.test.tsx (REQ-IDE-049 AC3: retry renders pending editor initialization before the ready probe completes) --> <!-- @impl: host/src/workspace-readiness.ts::startWorkspaceServices --> <!-- @impl: host/src/server.ts::server --> <!-- @impl: web-ui/src/api/client.ts::startSession --> <!-- @test: host/__tests__/workspace-readiness.test.js (REQ-IDE-049 AC3: clears a bounded timeout while the retry probe is pending) --> <!-- @test: web-ui/src/__tests__/api/client.test.ts (REQ-IDE-049 AC3: Retry waits past the prior editor timeout for the active probe) --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (REQ-IDE-049 AC3: marks a failed VS Code start as an editor-timeout retry) -->

**Constraints:**

- Editor recovery creates no replacement container, host terminal, terminal workspace, secondary session projection, or additional KV prefix scan.
- Preserve [REQ-IDE-056](#req-ide-056-editor-readiness-and-activity-merge) when readiness returns.

**Priority:** P1

**Dependencies:** [REQ-IDE-048](#req-ide-048-default-workspace-and-dashboard-owned-vs-code-sessions), [REQ-SESSION-001](session-lifecycle.md#req-session-001-session-creation-with-name-and-agent-type)

**Verification:** Automated: [Dashboard.test.tsx](../../web-ui/src/__tests__/components/Dashboard.test.tsx), [Layout.test.tsx](../../web-ui/src/__tests__/components/Layout.test.tsx), [container-status.test.ts](../../src/__tests__/routes/container-status.test.ts), [workspace-readiness.test.js](../../host/__tests__/workspace-readiness.test.js), [client.test.ts](../../web-ui/src/__tests__/api/client.test.ts), [session.test.ts](../../web-ui/src/__tests__/stores/session.test.ts), [ide-readiness-lifecycle.test.tsx](../../web-ui/src/__tests__/components/ide-readiness-lifecycle.test.tsx)

**Status:** Implemented

---

### REQ-IDE-056: Editor readiness and activity merge

**Intent:** Editor traffic and health telemetry publish progress without overwriting concurrent session changes.

**Applies To:** User

**Acceptance Criteria:**

1. Healthy editor metrics fresh-merge readiness into the primary session record without replacing concurrent lifecycle or user-owned fields. <!-- @impl: src/container/container-metrics.ts::collectMetrics --> <!-- @impl: src/lib/session-repository.ts::project --> <!-- @test: src/__tests__/container-metrics.test.ts (REQ-IDE-049 AC4: fresh-merges metrics and repairs readiness after a concurrent session update) -->
2. For a session observed running, an editor proxy response below HTTP 400 schedules an activity timestamp update and a generation-checked readiness update in D1. These writes preserve current lifecycle and user-owned fields and do not recreate deleted sessions. <!-- @impl: src/routes/vscode.ts::handleVscodeRequest --> <!-- @impl: src/lib/session-repository.ts::updateMutable --> <!-- @impl: src/lib/session-repository.ts::updateReadiness --> <!-- @test: src/__tests__/routes/vscode-auth-chain.test.ts (REQ-IDE-049 AC5: successful editor traffic repairs readiness on fresh primary session state) --> <!-- @test: src/__tests__/routes/vscode-auth-chain.test.ts (REQ-IDE-049 AC5: does not recreate a session deleted while editor activity resolves) -->

**Constraints:** Merge into authoritative session state, not a secondary session projection.

**Priority:** P1

**Dependencies:** [REQ-IDE-049](#req-ide-049-dashboard-vs-code-startup-and-recovery), [REQ-SESSION-001](session-lifecycle.md#req-session-001-session-creation-with-name-and-agent-type)

**Verification:** Automated: [container-metrics.test.ts](../../src/__tests__/container-metrics.test.ts), [vscode-auth-chain.test.ts](../../src/__tests__/routes/vscode-auth-chain.test.ts)

**Status:** Implemented

---

### REQ-IDE-050: Browser IDE status and ownership

**Intent:** Browser IDE readiness, retained windows, dashboard navigation, and authentication remain independently owned.

**Applies To:** User

**Acceptance Criteria:**

1. The readiness dot is green when ready, yellow while preparing or stopping, gray when stopped, and red on error, independent of terminal WebSocket state. <!-- @impl: web-ui/src/components/SessionStatCard.tsx::SessionStatCard --> <!-- @test: web-ui/src/__tests__/components/SessionStatCard.test.tsx (REQ-IDE-050 AC1: maps VS Code readiness %o to %s) -->
2. Every ready-card activation focuses or creates one stable browser tab for that session. <!-- @impl: web-ui/src/lib/browser-ide-window.ts::createBrowserIdeWindowOpener --> <!-- @test: web-ui/src/__tests__/lib/browser-ide-window.test.ts (REQ-IDE-050 AC2: focuses a live retained handle without navigation or a second open) -->
3. A blocked popup is reported through the existing dashboard error surface. <!-- @impl: web-ui/src/components/Layout.tsx::handleVscodeOpen --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (REQ-IDE-050 AC3: surfaces bounded popup-blocked feedback through the existing Layout error seam) -->
4. Browser IDE tabs open only within the user's synchronous activation of a ready Dashboard card or the eligible active-session header control in [REQ-IDE-003](#req-ide-003-ide-lifecycle-and-availability) AC6. <!-- @impl: web-ui/src/lib/browser-ide-window.ts::createBrowserIdeWindowOpener --> <!-- @impl: web-ui/src/components/Layout.tsx::handleVscodeOpen --> <!-- @test: web-ui/src/__tests__/lib/browser-ide-window.test.ts (REQ-IDE-050 AC4: opens every explicit gesture synchronously) --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (the passed handler synchronously opens the validated session URL with its stable named target (REQ-IDE-002)) -->
5. Stopping or deleting a session does not close its retained Browser IDE window. <!-- @impl: web-ui/src/components/Layout.tsx::handleStopSession --> <!-- @impl: web-ui/src/components/Layout.tsx::handleDeleteSession --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (does not close a retained Browser IDE window when its session stops or is deleted) -->
6. Opening Settings from the dashboard leaves dashboard storage and terminal ownership unchanged. <!-- @impl: web-ui/src/components/Layout.tsx::handleSettingsClick --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (REQ-IDE-050 AC6: keeps Settings dashboard-owned without opening the terminal Storage panel) -->
7. Browser IDE requests retain the existing session proxy authentication boundary. <!-- @impl: src/routes/vscode.ts::handleVscodeRequest --> <!-- @test: src/__tests__/routes/vscode-auth-chain.test.ts (REQ-IDE-050 AC7 / REQ-IDE-001: rejects an unauthenticated Browser IDE request) --> <!-- @test: src/__tests__/routes/vscode-auth-chain.test.ts (REQ-IDE-050 AC7: rejects a Browser IDE request from an inactive SaaS tier) --> <!-- @test: src/__tests__/routes/vscode-auth-chain.test.ts (REQ-IDE-050 AC7: rejects a Browser IDE request for a session the user does not own) -->

**Constraints:** The Worker-only standalone recovery path serves a navigation document, not a programmatic editor API. No new programmatic API, origin, agent launcher, or persistence system is introduced.

**Priority:** P1

**Dependencies:** [REQ-IDE-003](#req-ide-003-ide-lifecycle-and-availability), [REQ-IDE-048](#req-ide-048-default-workspace-and-dashboard-owned-vs-code-sessions), [REQ-IDE-049](#req-ide-049-dashboard-vs-code-startup-and-recovery)

**Verification:** Automated: [SessionStatCard.test.tsx](../../web-ui/src/__tests__/components/SessionStatCard.test.tsx), [browser-ide-window.test.ts](../../web-ui/src/__tests__/lib/browser-ide-window.test.ts), [Layout.test.tsx](../../web-ui/src/__tests__/components/Layout.test.tsx), [vscode-auth-chain.test.ts](../../src/__tests__/routes/vscode-auth-chain.test.ts)

**Status:** Implemented

---

### REQ-IDE-054: Browser IDE card activation

**Intent:** Whole-card activation performs exactly the action allowed by VS Code session state, preserving ordinary child controls except on stopped cards blocked by managed reconciliation.

**Applies To:** User

**Acceptance Criteria:**

1. Activating a stopped VS Code card starts that session. <!-- @impl: web-ui/src/components/Dashboard.tsx::handleSessionSelect --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-IDE-049 AC1 / REQ-IDE-054 AC1: starts a stopped VS Code session from the whole card) -->
2. A preparing or stopping card without an editor-readiness error has no parent button semantics or tab stop; its menu and timer retain their own availability. Vault remains subject to [REQ-VAULT-037](vault.md#req-vault-037-vault-on-vs-code-dashboard-cards). A card with an editor-readiness error can offer Retry without bypassing Start admission. <!-- @impl: web-ui/src/components/SessionStatCard.tsx::SessionStatCard --> <!-- @test: web-ui/src/__tests__/components/SessionStatCard.test.tsx (REQ-IDE-054 AC2: ignores a preparing VS Code card without disabling its child controls) --> <!-- @test: web-ui/src/__tests__/components/SessionStatCard.test.tsx (REQ-IDE-054 AC2: ignores a stopping VS Code card without disabling its child controls) -->
3. Activating a ready VS Code card opens the editor. <!-- @impl: web-ui/src/components/Dashboard.tsx::handleSessionSelect --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-IDE-054 AC3: opens from the whole card only after editor readiness) -->
4. A whole-card selection control is the sole surface for opening the editor and remains separate from Vault, menu, and timer buttons. <!-- @impl: web-ui/src/components/SessionStatCard.tsx::SessionStatCard --> <!-- @test: web-ui/src/__tests__/components/SessionStatCard.test.tsx (REQ-IDE-054 AC4: keeps whole-card Open control separate from child buttons) --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (keeps the renamed card selector and Vault, status, and menu in order (REQ-IDE-054)) -->
5. Keyboard actions handled by child controls do not activate the card. <!-- @impl: web-ui/src/components/SessionStatCard.tsx::SessionStatCard --> <!-- @test: web-ui/src/__tests__/components/SessionStatCard.test.tsx (does not activate the card when the kebab handles %p) --> <!-- @test: web-ui/src/__tests__/components/SessionStatCard.test.tsx (does not activate the card when the timer handles %p) --> <!-- @manual: documentation/lanes/vault.md#vault-control-presentation -->
6. A stopped card blocked by a preseed upgrade or managed reconciliation has no parent button semantics or tab stop; the blocked card may also disable pointer interaction with descendant controls. <!-- @impl: web-ui/src/components/SessionStatCard.tsx::SessionStatCard --> <!-- @test: web-ui/src/__tests__/components/SessionStatCard.test.tsx (applies reduced opacity and blocks clicks during %s) -->

**Constraints:**

- Card activation creates no terminal ownership and leaves ordinary nested menu and timer controls enabled, except for descendants blocked by AC6's stopped-card managed-update guard.
- Managed launch and ownership safeguards remain unchanged.

**Priority:** P1

**Dependencies:** [REQ-IDE-048](#req-ide-048-default-workspace-and-dashboard-owned-vs-code-sessions), [REQ-IDE-049](#req-ide-049-dashboard-vs-code-startup-and-recovery), [REQ-IDE-050](#req-ide-050-browser-ide-status-and-ownership)

**Verification:** Automated: [Dashboard.test.tsx](../../web-ui/src/__tests__/components/Dashboard.test.tsx), [SessionStatCard.test.tsx](../../web-ui/src/__tests__/components/SessionStatCard.test.tsx), [Layout.test.tsx](../../web-ui/src/__tests__/components/Layout.test.tsx); Manual: [Vault control presentation](../../documentation/lanes/vault.md#vault-control-presentation)

**Status:** Implemented

---

### REQ-IDE-064: VS Code Dashboard card presentation

**Intent:** Keep the card title and actions distinct at narrow widths.

**Applies To:** User

**Acceptance Criteria:**

1. When present, Vault precedes the status dot and menu, about 34 CSS pixels center-to-center from the dot at default scale. <!-- @impl: web-ui/src/components/SessionStatCard.tsx::SessionStatCard --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (keeps the renamed card selector and Vault, status, and menu in order (REQ-IDE-054)) --> <!-- @manual: documentation/lanes/vault.md#vault-control-presentation -->
2. A long renamed title ends in an ellipsis without shifting or overlapping the controls. <!-- @impl: web-ui/src/styles/session-stat-card.css::.session-stat-card__name --> <!-- @manual: documentation/lanes/vault.md#vault-control-presentation -->
3. The card selector exposes the complete accessible session name. <!-- @impl: web-ui/src/components/SessionStatCard.tsx::SessionStatCard --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (keeps the renamed card selector and Vault, status, and menu in order (REQ-IDE-054)) -->

**Constraints:** None.

**Priority:** P2

**Dependencies:** [REQ-IDE-054](#req-ide-054-browser-ide-card-activation)

**Verification:** Automated: [Layout.test.tsx](../../web-ui/src/__tests__/components/Layout.test.tsx); Manual: [Vault control presentation](../../documentation/lanes/vault.md#vault-control-presentation)

**Status:** Planned

---

### REQ-IDE-055: IDE lifecycle and connectivity are presented separately

**Intent:** A VS Code workspace reports authoritative lifecycle independently from temporary editor transport uncertainty.

**Applies To:** User

**Acceptance Criteria:**

1. The status indicator is yellow for starting/stopping, green for running/unreachable after editor readiness, gray for stopped or running/unreachable before editor readiness, and red for session or editor-readiness errors. <!-- @impl: web-ui/src/components/SessionStatCard.tsx::SessionStatCard --> <!-- @test: web-ui/src/__tests__/components/SessionStatCard.test.tsx (REQ-IDE-050 AC1: maps VS Code readiness %o to %s) -->
2. Status-read failure retains the last accepted ordered lifecycle and readiness state. <!-- @test: web-ui/src/__tests__/components/ide-readiness-lifecycle.test.tsx (REQ-IDE-055 AC2: failed status reads preserve) --> <!-- @impl: web-ui/src/stores/session-polling.ts::refreshSessionStatusesOnce --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (REQ-SESSION-010/012/029: failed status reads retain workspace authority and expose unavailable until recovery) -->
3. On status-read failure, the Dashboard presents a distinct accessible status-unavailable notice. <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-SESSION-010/029: %s announces unavailable status without replacing cards and clears on recovery) -->

**Notes:** The presentation and evidence boundary is documented in [Backend authority and connectivity](../../documentation/lanes/container.md#backend-authority-and-connectivity).

**Constraints:** Editor readiness is separate evidence from process lifecycle and transport reachability.

**Priority:** P0

**Dependencies:** [REQ-SESSION-010](session-lifecycle.md#req-session-010-session-lifecycle-is-observable-from-one-d1-projection), [REQ-SESSION-012](session-lifecycle.md#req-session-012-transport-retry-never-invents-lifecycle-state)

**Verification:** Automated: [SessionStatCard.test.tsx](../../web-ui/src/__tests__/components/SessionStatCard.test.tsx), [Dashboard.test.tsx](../../web-ui/src/__tests__/components/Dashboard.test.tsx), [session.test.ts](../../web-ui/src/__tests__/stores/session.test.ts), [ide-readiness-lifecycle.test.tsx](../../web-ui/src/__tests__/components/ide-readiness-lifecycle.test.tsx)

**Status:** Implemented

---

### REQ-IDE-063: Retained browser editor window ownership

**Intent:** Temporary editor transport uncertainty does not create a new session or discard the user's external editor window.

**Applies To:** User

**Acceptance Criteria:**

1. Backend `unreachable` retains the external editor window or tab. The editor does not mount as a Dashboard component. <!-- @impl: web-ui/src/lib/browser-ide-window.ts::createBrowserIdeWindowOpener --> <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @manual: Terminal snapshot restoration acceptance -->
2. Explicit Open for a ready running/unreachable editor focuses its live retained window or opens its named session target when no live handle remains, without invoking Start. <!-- @impl: web-ui/src/lib/browser-ide-window.ts::createBrowserIdeWindowOpener --> <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-SESSION-010 AC5 / REQ-AGENT-175 AC3: unreachable ready editor opens during pending update without starting) --> <!-- @test: web-ui/src/__tests__/lib/browser-ide-window.test.ts (REQ-IDE-050 AC2: focuses a live retained handle without navigation or a second open) -->
3. Client countdown expiry cannot declare the session stopped, close its editor window or dispose workspace state. No recovery-countdown display is required. <!-- @impl: web-ui/src/lib/sleep-timer.ts::getSleepTimerInfo --> <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @test: web-ui/src/__tests__/components/workspace-lifecycle.test.tsx (expires the rendered idle timer without inventing stopped lifecycle) --> <!-- @manual: Terminal snapshot restoration acceptance -->
4. Newer authoritative `stopping`/`stopped` or successful deletion evidence permits disposal. <!-- @impl: web-ui/src/stores/session-polling.ts::refreshSessionStatusesOnce --> <!-- @impl: web-ui/src/stores/session.ts::sessionStore --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (fresh ordered stopped after 4503 disposes only its session and preserves restart tabs) -->

**Constraints:**

- Readiness is independent of lifecycle and reachability under [REQ-IDE-055](#req-ide-055-ide-lifecycle-and-connectivity-are-presented-separately).
- The window remains browser-owned under [REQ-IDE-050](#req-ide-050-browser-ide-status-and-ownership); authoritative lifecycle evidence permits workspace disposal, not automatic external-window closure.

**Priority:** P0

**Dependencies:** [REQ-IDE-050](#req-ide-050-browser-ide-status-and-ownership), [REQ-IDE-055](#req-ide-055-ide-lifecycle-and-connectivity-are-presented-separately)

**Verification:** Automated: [browser-ide-window.test.ts](../../web-ui/src/__tests__/lib/browser-ide-window.test.ts), [Dashboard.test.tsx](../../web-ui/src/__tests__/components/Dashboard.test.tsx), [session.test.ts](../../web-ui/src/__tests__/stores/session.test.ts), [workspace-lifecycle.test.tsx](../../web-ui/src/__tests__/components/workspace-lifecycle.test.tsx); Manual: [Terminal snapshot restoration acceptance](../../documentation/lanes/terminal-and-ide.md#terminal-snapshot-restoration-acceptance)

**Status:** Implemented

---

---

### REQ-IDE-067: Live Pi attachment selection in the Browser IDE

**Intent:** An explicit IDE launch selects the intended live Code or Vibe attachment without changing other editor windows.

**Applies To:** User

**Acceptance Criteria:**

1. Live Pi launch or reattach affects only the selected editor. A blocked launch leaves other editors unchanged. <!-- @impl: web-ui/src/lib/browser-ide-window.ts::createBrowserIdeWindowOpener --> <!-- @test: web-ui/src/__tests__/lib/browser-ide-window.test.ts (delivers launch and reattach only to the selected editor and leaves both editors unchanged when blocked) -->
2. An editor opened without live intent does not attach to Pi, even when reusing an editor. <!-- @impl: web-ui/src/lib/browser-ide-window.ts::createBrowserIdeWindowOpener --> <!-- @test: web-ui/src/__tests__/lib/browser-ide-window.test.ts (clears the previous Pi selection when a fresh opener reuses the named editor without intent) -->
3. If attachment selection cannot be shared, the editor still opens without attaching to Pi. <!-- @impl: web-ui/src/lib/browser-ide-window.ts::createBrowserIdeWindowOpener --> <!-- @impl: openvscode/agent-sidebar/src/welcome.ts::livePiScript --> <!-- @test: web-ui/src/__tests__/lib/browser-ide-window.test.ts (opens the editor even when it cannot deliver the live attachment selection) --> <!-- @test: host/__tests__/browser-ide-live-vibe.test.js (leaves the ordinary editor welcome usable when attachment selection is unavailable) --> <!-- @test: web-ui/src/__tests__/lib/browser-ide-window.test.ts (does not leave a readable previous selection when a replacement write fails) --> <!-- @test: web-ui/src/__tests__/lib/browser-ide-window.test.ts (returns a retained window that navigated away to the editor without reusing Pi intent) --> <!-- @impl: src/routes/vscode.ts::handleVscodeRequest --> <!-- @test: host/__tests__/browser-ide-live-vibe.test.js (standalone recovery clears only the selected session before Welcome can read it) --> <!-- @test: web-ui/src/__tests__/lib/browser-ide-window.test.ts (returns a cross-origin retained tab through standalone recovery before the editor can read old intent) -->
4. When revalidation confirms the same live Vibe attachment, the selected editor keeps its existing Chat mounted. <!-- @impl: web-ui/src/lib/browser-ide-window.ts::createBrowserIdeWindowOpener --> <!-- @impl: openvscode/agent-sidebar/src/welcome.ts::livePiScript --> <!-- @test: host/__tests__/browser-ide-live-vibe.test.js (a replaced Vibe selection refreshes once without remounting the existing attachment) -->

**Constraints:** Selection does not grant attachment authority. The recovery document’s final response restricts its script by nonce and denies framing. <!-- @impl: src/index.ts::withSecurityHeaders --> <!-- @test: src/__tests__/security/early-return-security.test.ts (REQ-IDE-067: Worker recovery retains matching nonce CSP and denies framing) -->

**Priority:** P1

**Dependencies:** [REQ-IDE-063](#req-ide-063-retained-browser-editor-window-ownership)

**Verification:** Automated: [Browser IDE windows](../../web-ui/src/__tests__/lib/browser-ide-window.test.ts), [Live editor fallback](../../host/__tests__/browser-ide-live-vibe.test.js), [Final recovery headers](../../src/__tests__/security/early-return-security.test.ts)

**Status:** Implemented

---

### REQ-IDE-065: Attach IDE to the running Code terminal

**Intent:** Drive the current Code session from the IDE without starting a second Pi.

**Applies To:** User

**Acceptance Criteria:**

1. An IDE terminal attached to Code shows the existing primary terminal's scrollback and output, and sends input to that same terminal. <!-- @impl: openvscode/agent-sidebar/src/welcome-extension.ts::liveCodeTerminal --> <!-- @test: host/__tests__/browser-ide-live-vibe.test.js (REQ-IDE-065: browser relays existing PTY restore, output, and input for the selected Code terminal) --> <!-- @test: openvscode/agent-sidebar/test/welcome-extension.test.ts (REQ-IDE-065: Live Code terminal relays shared output and detaches on close) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#browser-ide-native-manual-acceptance --> <!-- @test: host/__tests__/session-wire-protocol.test.js (REQ-IDE-065: existing IDE clients receive binary PTY output and exit status; ordinary clients keep text) -->
2. An attachment can neither start nor kill the primary PTY. <!-- @impl: host/src/terminal-ws.ts::attachTerminalConnectionHandler --> <!-- @test: host/__tests__/terminal-agent-events.test.js (REQ-IDE-065: existing-only IDE attachment cannot open, kill, or write to a stale primary) -->
3. An attachment requires the same-origin session owner, current generation, and current Code writer. A replaced writer cannot receive input from the old attachment. <!-- @impl: src/routes/terminal.ts::handleWebSocketUpgrade --> <!-- @impl: host/src/pi-web-runtime.ts::codeAttachmentTicket --> <!-- @test: src/__tests__/routes/terminal-ws.test.ts (REQ-IDE-065: refuses IDE attachment to a stale generation without forwarding) --> <!-- @test: host/__tests__/terminal-agent-events.test.js (REQ-IDE-065: existing-only IDE attachment cannot open, kill, or write to a stale primary) --> <!-- @test: host/__tests__/terminal-agent-events.test.js (REQ-IDE-065: a real writer process exiting fences input even while the primary PTY survives) -->

**Constraints:** Dedicated IDE workspaces and the independent Session Agent profile do not use this attachment.

**Priority:** P1

**Dependencies:** [REQ-IDE-002](#req-ide-002-session-isolated-ide-not-bucket-stable), [REQ-AGENT-272](agents.md#req-agent-272-pi-chat-and-terminal-transcript-handoff)

**Verification:** Automated: [Terminal upgrade](../../src/__tests__/routes/terminal-ws.test.ts), [Host terminal connection](../../host/__tests__/terminal-agent-events.test.js), [PTY framing](../../host/__tests__/session-wire-protocol.test.js), [Browser bridge](../../host/__tests__/browser-ide-live-vibe.test.js), [IDE terminal](../../openvscode/agent-sidebar/test/welcome-extension.test.ts); Manual: [Live Code acceptance](../../documentation/lanes/terminal-and-ide.md#browser-ide-native-manual-acceptance)

**Status:** Planned

---

### REQ-IDE-066: Attach IDE to the running Vibe conversation

**Intent:** Use the same live Vibe conversation from the Browser IDE without starting another Pi.

**Applies To:** User

**Acceptance Criteria:**

1. An IDE opened from Vibe embeds the current stock Chat attachment. <!-- @impl: openvscode/agent-sidebar/src/welcome.ts::renderWelcomeHtml --> <!-- @test: host/__tests__/browser-ide-live-vibe.test.js (REQ-IDE-066: IDE renders the current stock Vibe attachment without switching or starting Pi) -->
2. The IDE does not open a stale, unconfirmed, or cross-origin attachment. <!-- @impl: openvscode/agent-sidebar/src/welcome.ts::renderWelcomeHtml --> <!-- @test: host/__tests__/browser-ide-live-vibe.test.js (REQ-IDE-066: refuses mismatched attachments and leaves dedicated IDE launches alone) -->
3. Both views show the same transcript and replies. <!-- @impl: openvscode/agent-sidebar/src/welcome.ts::livePiScript --> <!-- @manual: documentation/lanes/terminal-and-ide.md#browser-ide-native-manual-acceptance -->
4. A prompt from either view reaches that conversation. <!-- @impl: openvscode/agent-sidebar/src/welcome.ts::livePiScript --> <!-- @manual: documentation/lanes/terminal-and-ide.md#browser-ide-native-manual-acceptance -->

**Constraints:** Launch intent grants no authority. The stock requests retain normal session ownership, same-origin and generation checks. Dedicated IDE startup remains independent.

**Priority:** P1

**Dependencies:** [REQ-IDE-002](#req-ide-002-session-isolated-ide-not-bucket-stable), [REQ-AGENT-272](agents.md#req-agent-272-pi-chat-and-terminal-transcript-handoff)

**Verification:** Automated: [Vibe webview bootstrap](../../host/__tests__/browser-ide-live-vibe.test.js); Manual: [Live Vibe acceptance](../../documentation/lanes/terminal-and-ide.md#browser-ide-native-manual-acceptance)

**Status:** Planned
