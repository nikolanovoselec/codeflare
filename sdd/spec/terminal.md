# Terminal

PTY management, immutable classic or Herdr terminal ownership, WebSocket transport, MultiView workspaces, browser terminal boundaries, and mobile/browser compatibility.

Persisted Herdr state and runtime lifetime are documented in [Sessions & Runtime](../../documentation/lanes/container.md).

**Domain owner:** Frontend (SolidJS + xterm.js) + Container (terminal server)

### Key Concepts

- **PTY** -- Pseudo-terminal; the OS-level device that bridges a shell process to terminal I/O over the WebSocket.
- **WebSocket** -- The bidirectional transport carrying raw terminal data and JSON control messages between browser and container.
- **Terminal Mode** -- The immutable `classic` or `herdr` ownership choice stamped when a session is created; missing or invalid historical values resolve to `classic`.
- **Terminal Surface** -- One xterm.js and outer PTY. Classic sessions expose terminal IDs `1` through `6`; Herdr sessions expose only terminal ID `1`.
- **Herdr Runtime** -- The named, container-local terminal multiplexer that owns tabs, panes, splits, workspaces, shells, and agents inside an opt-in Herdr session.
- **MultiView** -- A virtual frontend workspace that displays one active surface from each of multiple existing backend sessions without creating another backend session.
- **VirtualKeyboard API** -- The browser API (`navigator.virtualKeyboard`) used to detect keyboard geometry changes and control `overlaysContent` behavior.
- **Touch Gesture** -- Swipe-based input on touchscreens, translated to arrow keys (horizontal) or terminal scroll (vertical).
- **Scroll Stability** -- The set of mechanisms (viewport overflow hidden, scroll-drop detection, programmatic suppression) that prevent the terminal from jumping during output bursts or keyboard transitions.

### Out of Scope

- Terminal recording and playback (session replay)
- Collaborative terminal sharing (multi-user viewing or input on the same PTY)
- Saved terminal command presets / header "bookmarks" (feature removed; see [changes.md](changes.md))
- Running Codeflare and Herdr topology controls simultaneously inside one session
- Native mobile app (Codeflare runs entirely in the mobile browser)
- Offline mobile support (requires active WebSocket connection to container)

### Domain Dependencies

- **Session Lifecycle** (container must be running) -- Terminal connections require an active, running container. Backend lifecycle authority is distinct from device-local connectivity.
- **Authentication** (WebSocket auth) -- WebSocket upgrade requests are authenticated via the Worker middleware and container auth token.
- **Terminal compatibility implementation** -- Mobile features extend xterm rendering/input through mobile.ts, touch-gestures.ts and terminal-mobile-input.ts.

---

## Terminal ownership and runtime

<a id="req-term-001-up-to-6-terminal-tabs-per-session"></a>
### REQ-TERM-001: Terminal surface count follows session mode

**Intent:** Each Terminal session preserves its immutable ownership mode: classic exposes Codeflare tabs and tiling, while Herdr exposes one outer surface and owns inner topology.

**Applies To:** User

**Acceptance Criteria:**

1. Classic single-session view supports terminal IDs `1` through `6`, tabs, labels, saved layouts, and tiling. <!-- @impl: web-ui/src/components/TerminalArea.tsx::TerminalArea --> <!-- @test: web-ui/src/__tests__/components/TerminalArea.test.tsx (renders classic tabs and tiling controls) --> <!-- @test: web-ui/src/__tests__/stores/session-tabs.test.ts (returns null when max terminals reached) --> <!-- @test: web-ui/src/__tests__/components/TerminalTabs.test.tsx (should display correct tab names from config) --> <!-- @test: web-ui/src/__tests__/stores/tiling.test.ts (should persist layout to localStorage) -->
2. Herdr shows one outer terminal at ID `1` without Classic topology controls. <!-- @impl: web-ui/src/components/TerminalArea.tsx::TerminalArea --> <!-- @test: web-ui/src/__tests__/components/TerminalArea.test.tsx (renders one Herdr surface without classic tabs or tiling controls) -->
3. Dashboard starts without a terminal surface. One connected untiled Classic or single Herdr pane may stay mounted, hidden and inert, for same-generation return. <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (retains one mounted Terminal pane on Dashboard and discards it on %s) --> <!-- @impl: web-ui/src/components/TerminalArea.tsx::TerminalArea --> <!-- @test: web-ui/src/__tests__/components/TerminalArea.test.tsx (REQ-TERM-011: renders no terminal panes on Dashboard even when sessions are running) -->
4. A VS Code workspace mounts no standalone terminal surface. <!-- @impl: web-ui/src/components/TerminalArea.tsx::TerminalArea --> <!-- @test: web-ui/src/__tests__/components/TerminalArea.test.tsx (does not give a VS Code active session terminal workspace or WebSocket ownership) -->
5. MultiView resolves each member from its ownership mode. <!-- @impl: web-ui/src/stores/terminal-workspace.ts::openMultiView --> <!-- @test: web-ui/src/__tests__/stores/terminal-workspace.test.ts (resolves mixed MultiView members by immutable terminal mode) -->
6. In Classic, tab `1` stays first. Dragging another tab by its handle reorders without selecting it; cancellation preserves the order. <!-- @impl: web-ui/src/components/TerminalTabs.tsx::TerminalTabs --> <!-- @test: web-ui/src/__tests__/components/TerminalTabs.test.tsx (moves a handle across the saved order without selecting the dragged tab) --> <!-- @test: web-ui/src/__tests__/components/TerminalTabs.test.tsx (abandons a drag on %s) -->

**Constraints:**

- The stable WebSocket path remains `/api/terminal/{sessionId}-{terminalId}/ws`.
- Previously deleted browser-local layouts cannot be recovered; absent classic layout state initializes defaults.

**Priority:** P0

**Dependencies:** [REQ-SESSION-002](session-lifecycle.md#req-session-002-one-container-per-session-isolation), [REQ-TERM-034](#req-term-034-terminal-mode-assignment-is-immutable)

**Verification:** Automated: [TerminalArea.test.tsx](../../web-ui/src/__tests__/components/TerminalArea.test.tsx), [terminal-workspace.test.ts](../../web-ui/src/__tests__/stores/terminal-workspace.test.ts), [session-tabs.test.ts](../../web-ui/src/__tests__/stores/session-tabs.test.ts), [TerminalTabs.test.tsx](../../web-ui/src/__tests__/components/TerminalTabs.test.tsx), [tiling.test.ts](../../web-ui/src/__tests__/stores/tiling.test.ts)

**Status:** Implemented

---

### REQ-TERM-034: Terminal mode assignment is immutable

**Intent:** Session ownership is selected only at creation, remains stable for the session lifetime, and defaults safely for historical records.

**Applies To:** User

**Acceptance Criteria:**

1. New sessions use classic ownership by default and Herdr ownership only after the authenticated user opts in. <!-- @impl: src/routes/session/crud.ts::default --> <!-- @test: src/__tests__/routes/session.test.ts (creates a new session with default name) --> <!-- @test: src/__tests__/routes/session.test.ts (stamps Herdr only when the server preference is exactly true) -->
2. Missing or invalid historical ownership resolves to classic. <!-- @impl: src/types.ts::resolveTerminalMode --> <!-- @impl: src/routes/session/crud.ts::toWorkspaceApiSession --> <!-- @test: src/__tests__/routes/session.test.ts (resolves missing and invalid historical terminal modes to classic) -->
3. Changing the preference never mutates an existing session's mode. <!-- @impl: src/routes/preferences.ts::mergePreferences --> <!-- @test: src/__tests__/routes/preferences.test.ts (persists Herdr preference independently of existing session records) -->
4. Clients cannot choose or patch the authoritative stamp. <!-- @impl: src/routes/session/crud.ts::CreateSessionBody --> <!-- @test: src/__tests__/routes/session.test.ts (rejects client-selected terminal mode) --> <!-- @test: src/__tests__/routes/session.test.ts (rejects terminal mode mutation) -->
5. Settings presents Herdr as a beta option, contrasts its workspaces, splits, panes, and agent status with classic tabs and tiling, and states that the choice applies to new sessions. <!-- @impl: web-ui/src/components/settings/SessionSection.tsx::SessionSection --> <!-- @test: web-ui/src/__tests__/components/settings/SessionSection.test.tsx (REQ-TERM-034 AC5: explains Herdr and marks the terminal experience as beta) -->

**Constraints:**

- The persisted session stamp, never current preference or browser input, governs routing, startup, resume, prewarm, cleanup, and rendering.

**Priority:** P0

**Dependencies:** [REQ-SESSION-002](session-lifecycle.md#req-session-002-one-container-per-session-isolation)

**Verification:** Automated: [session.test.ts](../../src/__tests__/routes/session.test.ts), [preferences.test.ts](../../src/__tests__/routes/preferences.test.ts), [SessionSection.test.tsx](../../web-ui/src/__tests__/components/settings/SessionSection.test.tsx)

**Status:** Implemented

---

### REQ-TERM-002: WebSocket connection to container PTY

**Intent:** Each terminal surface connects to its outer PTY through the existing WebSocket; classic renders its shell or agent directly and Herdr renders the official client without a new browser protocol.

**Applies To:** User

**Acceptance Criteria:**

1. The stable WebSocket route accepts a backend session identity and terminal IDs `1` through `6`. <!-- @impl: src/routes/terminal.ts::validateWebSocketRoute --> <!-- @test: src/__tests__/routes/terminal-route-validate.test.ts (REQ-TERM-002 AC1: WS URL pattern /api/terminal/{sessionId}-{terminalId}/ws) -->
2. Authenticated session lookup rejects IDs above `1` for Herdr while permitting valid classic IDs. <!-- @impl: src/routes/terminal.ts::handleWebSocketUpgrade --> <!-- @test: src/__tests__/routes/terminal-route-validate.test.ts (mode-aware terminal authorization) --> <!-- @test: src/__tests__/routes/terminal-ws.test.ts (REQ-TERM-002: authenticated classic terminal 6 forwards its identity while Herdr denies it before container access) -->
3. The terminal endpoint upgrades the HTTP request to a WebSocket connected to the requested in-container terminal. <!-- @impl: src/routes/terminal.ts::handleWebSocketUpgrade --> <!-- @test: src/__tests__/routes/terminal.test.ts (validateWebSocketRoute / REQ-TERM-002 (terminal WebSocket connection to container PTY)) -->
4. Each mode starts its owned terminal experience in a full-color PTY. <!-- @impl: host/src/server.ts::TERMINAL_MODE --> <!-- @impl: host/src/session.ts::Session --> <!-- @test: host/__tests__/terminal-mode.test.js (defaults missing and invalid values to classic login Bash) --> <!-- @test: host/__tests__/terminal-mode.test.js (selects the fixed Herdr launcher without shell arguments) --> <!-- @test: host/__tests__/session-wire-protocol.test.js (REQ-TERM-002 AC3: PTY spawned as a full-color login shell) -->
5. Raw terminal data flows over the WebSocket without JSON wrapping so binary-clean PTY output is preserved. <!-- @impl: host/src/session.ts::Session --> <!-- @test: host/__tests__/session-wire-protocol.test.js (REQ-TERM-002 AC5: raw PTY output reaches clients without JSON wrapping) -->

6. Enterprise reconnect rebinds only the credential to verified same-owner authority, treating invalid context as same-generation revocation; the immutable principal and running compute remain unchanged. <!-- @test: src/__tests__/routes/terminal-native-pi-authority.test.ts (REQ-ENTERPRISE-090: failed renewal revokes old authority while ordinary terminal remains usable) --> <!-- @test: src/__tests__/routes/terminal-native-pi-authority.test.ts (REQ-ENTERPRISE-090: a changed human subject cannot replace the immutable same-email session principal) --> <!-- @impl: src/routes/terminal.ts::handleWebSocketUpgrade --> <!-- @impl: src/container/review-session-human.ts::bindReviewSessionHuman --> <!-- @test: src/__tests__/routes/terminal-native-pi-authority.test.ts (REQ-TERM-002: same-owner warm reconnect refreshes %s authority without restarting compute) --> <!-- @test: src/__tests__/routes/terminal-native-pi-authority.test.ts (REQ-ENTERPRISE-090: %s human reconnect cannot retain a previously valid sealed credential) -->
7. Unconfirmed or stale-generation credential revocation rejects reconnect with close code `1011` instead of forwarding it. <!-- @impl: src/routes/terminal.ts::handleWebSocketUpgrade --> <!-- @test: src/__tests__/routes/terminal-native-pi-authority.test.ts (REQ-ENTERPRISE-090: unconfirmed credential revocation rejects the reconnect rather than forwarding it) --> <!-- @test: src/__tests__/routes/terminal-native-pi-authority.test.ts (REQ-ENTERPRISE-090: stale reconnect cannot revoke valid replacement-generation authority) -->

**Constraints:**

- Unavailable renewal warnings expose only a closed stage/failure classification, never credentials, identifiers, claims or arbitrary errors. <!-- @impl: src/routes/terminal.ts::handleWebSocketUpgrade --> <!-- @test: src/__tests__/routes/terminal-native-pi-authority.test.ts (REQ-ENTERPRISE-090: %s human reconnect cannot retain a previously valid sealed credential) --> <!-- @test: src/__tests__/routes/terminal-native-pi-authority.test.ts (REQ-ENTERPRISE-090: a changed human subject cannot replace the immutable same-email session principal) -->
- WebSocket upgrade handling must run before the application router.
- All proxied HTTP requests from the DO to the container carry the shared container auth token; only the health and activity probes are exempt.

**Priority:** P0

**Dependencies:** [REQ-SESSION-002](session-lifecycle.md#req-session-002-one-container-per-session-isolation), [REQ-AUTH-005](authentication.md#req-auth-005-three-tier-authorization-middleware)

**Verification:** Automated: [session-wire-protocol.test.js](../../host/__tests__/session-wire-protocol.test.js), [terminal-mode.test.js](../../host/__tests__/terminal-mode.test.js), [terminal-native-pi-authority.test.ts](../../src/__tests__/routes/terminal-native-pi-authority.test.ts), [terminal-route-validate.test.ts](../../src/__tests__/routes/terminal-route-validate.test.ts), [terminal.test.ts](../../src/__tests__/routes/terminal.test.ts), [terminal-ws.test.ts](../../src/__tests__/routes/terminal-ws.test.ts)

**Status:** Implemented

---

### REQ-TERM-019: Terminal WebSocket Control Frames and Protocol Guards

**Intent:** The terminal WebSocket protocol must separate raw PTY bytes from out-of-band control behavior while avoiding client-side protocol noise that agent TUIs do not consume.

**Applies To:** User

**Acceptance Criteria:**

1. Out-of-band control messages (resize, process-name, restore, and client-requested PTY termination) are encoded as JSON objects identifiable by a leading type-discriminator field. <!-- @impl: host/src/session.ts::Session --> <!-- @impl: host/src/terminal-ws.ts::attachTerminalConnectionHandler --> <!-- @impl: web-ui/src/stores/terminal.ts::dispose --> <!-- @test: host/__tests__/session-wire-protocol.test.js (REQ-TERM-019 AC1: host-originated control frames are typed JSON) -->
2. For ordinary terminal connections, the host ignores unknown typed JSON within its bounded control-message parsing window; input outside that window remains raw terminal input. <!-- @impl: host/src/terminal-ws.ts::attachTerminalConnectionHandler --> <!-- @test: host/__tests__/terminal-agent-events.test.js (REQ-TERM-019 AC2: unknown typed JSON is dropped while terminal input reaches the bound Session) -->
3. No application-level ping/pong is implemented; the transport layer handles WebSocket keepalive on its own. <!-- @impl: host/src/session.ts::Session --> <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (useTerminal hook) --> <!-- @test: host/__tests__/terminal-agent-events.test.js (REQ-TERM-019 AC3: keepalive emits protocol pings without application JSON heartbeat) -->
4. Optional emulator-generated VT reports, including color-scheme responses and pushes, do not enter the PTY input stream. <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (should disable xterm color-scheme reporting so no CSI ?997 report can reach the PTY) -->
5. In ordinary terminals, the browser displays unknown typed messages as raw output. <!-- @impl: web-ui/src/stores/terminal-protocol.ts::parseControlMessage --> <!-- @test: web-ui/src/__tests__/stores/terminal.test.ts (should write unknown JSON control messages (e.g. pong) as raw terminal data) -->

**Constraints:**

- [IDE attach-only connections](browser-ide.md#req-ide-065-attach-ide-to-the-running-code-terminal) carry PTY input and display output as binary UTF-8 frames. Text is reserved for recognized controls; unknown text cannot reach the PTY or appear as terminal output. <!-- @impl: host/src/terminal-ws.ts::attachTerminalConnectionHandler --> <!-- @impl: host/src/session.ts::start --> <!-- @impl: openvscode/agent-sidebar/src/welcome.ts::livePiScript --> <!-- @test: host/__tests__/terminal-agent-events.test.js (REQ-IDE-065: existing-only IDE attachment cannot open, kill, or write to a stale primary) --> <!-- @test: host/__tests__/browser-ide-live-vibe.test.js (REQ-IDE-065: browser relays existing PTY restore, output, and input for the selected Code terminal) -->
- Control messages are JSON-framed out-of-band data; PTY output remains raw bytes.
- Protocol keepalive and browser/emulator guard behavior may require integration/manual verification when no genuine unit-test seam exists.

**Priority:** P0

**Dependencies:** [REQ-TERM-002](#req-term-002-websocket-connection-to-container-pty)

**Verification:** Automated: [session-wire-protocol.test.js](../../host/__tests__/session-wire-protocol.test.js), [terminal.test.ts](../../web-ui/src/__tests__/stores/terminal.test.ts), [useTerminal.test.ts](../../web-ui/src/__tests__/hooks/useTerminal.test.ts), [terminal-agent-events.test.js](../../host/__tests__/terminal-agent-events.test.js), [IDE bridge](../../host/__tests__/browser-ide-live-vibe.test.js)

**Status:** Implemented

---

### REQ-TERM-003: Automatic WebSocket reconnection on transient failures

**Intent:** Transient network failures (connection drops, server restarts) trigger automatic reconnection so the user does not need to manually refresh.

**Applies To:** User

**Acceptance Criteria:**

1. The retryable close-code set covers the standard WebSocket "transient" codes: going-away, abnormal-closure, unexpected-condition, service-restart, and try-again-later. <!-- @impl: web-ui/src/lib/constants.ts::WS_RETRYABLE_CLOSE_CODES --> <!-- @test: web-ui/src/__tests__/stores/terminal.test.ts (Terminal Store / REQ-TERM-003 (WS reconnect with exponential backoff (reconnectBackoffMs)) / REQ-TERM-004 (WebSocket lifecycle: connect, attach, detach, close-codes 4503/1013) / REQ-TERM-008 (flushWriteBuffer batches xterm writes for performance)) -->
2. Reconnection uses a backoff delay between attempts (see [REQ-TERM-020](#req-term-020-terminal-reconnect-teardown-timeout-and-backoff-timing) AC3) and retries indefinitely while close codes remain in the retryable set. <!-- @impl: web-ui/src/lib/constants.ts::WS_RECONNECT_BASE_MS --> <!-- @test: web-ui/src/__tests__/stores/terminal.test.ts (Terminal Store / REQ-TERM-003 (WS reconnect with exponential backoff (reconnectBackoffMs)) / REQ-TERM-004 (WebSocket lifecycle: connect, attach, detach, close-codes 4503/1013) / REQ-TERM-008 (flushWriteBuffer batches xterm writes for performance)) -->
3. Reconnection restores the terminal from the authoritative host snapshot under [REQ-SESSION-245](session-lifecycle.md#req-session-245-transport-recovery-terminal-snapshot-and-editor-state), not by replaying the old client buffer. <!-- @impl: web-ui/src/stores/terminal.ts::connect --> <!-- @test: web-ui/src/__tests__/stores/terminal.test.ts (REQ-SESSION-012 AC7 / REQ-TERM-003: delivered 1011 backs off, restores the same terminal and accepts fresh input/output) -->
4. During reconnection, old input delivery ends before its replacement begins, so a keystroke is not sent twice. <!-- @impl: web-ui/src/stores/terminal.ts::terminalStore --> <!-- @test: web-ui/src/__tests__/stores/terminal.test.ts (Terminal Store / REQ-TERM-003 (WS reconnect with exponential backoff (reconnectBackoffMs)) / REQ-TERM-004 (WebSocket lifecycle: connect, attach, detach, close-codes 4503/1013) / REQ-TERM-008 (flushWriteBuffer batches xterm writes for performance)) -->
5. Reconnection attempts are cancellable so parallel retry loops cannot accumulate across rapid disconnect-reconnect cycles. <!-- @impl: web-ui/src/stores/terminal.ts::terminalStore --> <!-- @test: web-ui/src/__tests__/stores/terminal.test.ts (Terminal Store / REQ-TERM-003 (WS reconnect with exponential backoff (reconnectBackoffMs)) / REQ-TERM-004 (WebSocket lifecycle: connect, attach, detach, close-codes 4503/1013) / REQ-TERM-008 (flushWriteBuffer batches xterm writes for performance)) -->
6. Dead-container state is never inferred from a retry-failure counter; only the server-authoritative container-stopped close code stops retries. <!-- @impl: web-ui/src/stores/terminal.ts::terminalStore --> <!-- @test: web-ui/src/__tests__/stores/terminal.test.ts (Terminal Store / REQ-TERM-003 (WS reconnect with exponential backoff (reconnectBackoffMs)) / REQ-TERM-004 (WebSocket lifecycle: connect, attach, detach, close-codes 4503/1013) / REQ-TERM-008 (flushWriteBuffer batches xterm writes for performance)) -->

**Constraints:**

- Input subscription placement follows [Transport Recovery](../../documentation/lanes/terminal-and-ide.md#transport-recovery).
- Retry loops are cancelled when a session is disposed (for example, when the session is stopped or the user navigates away).
- Dashboard navigation schedules a WebSocket disconnect grace period. Only the one parked, previously connected pane is exempt; it accepts no input or resize and does not reconnect until foreground return.

**Priority:** P1

**Dependencies:** [REQ-TERM-002](#req-term-002-websocket-connection-to-container-pty)

**Verification:** Automated: [terminal-connect-timeout.test.ts](../../web-ui/src/__tests__/stores/terminal-connect-timeout.test.ts), [terminal-reconnect-backoff.test.ts](../../web-ui/src/__tests__/stores/terminal-reconnect-backoff.test.ts), [terminal.test.ts](../../web-ui/src/__tests__/stores/terminal.test.ts)

**Status:** Implemented

---

### REQ-TERM-020: Terminal Reconnect Teardown, Timeout, and Backoff Timing

**Intent:** Terminal reconnection must handle in-flight sockets, stalled handshakes, and retry timing without noisy browser errors or parallel retry loops.

**Applies To:** User

**Acceptance Criteria:**

1. Normal teardown during a pending WebSocket handshake waits to close that socket until the handshake settles, without a premature-close error during rapid disconnect and reconnect. <!-- @impl: web-ui/src/stores/terminal.ts::disconnect --> <!-- @impl: web-ui/src/stores/terminal.ts::connect --> <!-- @test: web-ui/src/__tests__/stores/terminal.test.ts (REQ-TERM-020 AC1: quiet teardown of in-flight connections) -->
2. After mobile app-switch, retire a CONNECTING attempt when its existing timeout expires without close/error, then force-close and schedule backoff. <!-- @impl: web-ui/src/stores/terminal.ts::connect --> <!-- @test: web-ui/src/__tests__/stores/terminal-connect-timeout.test.ts (Terminal Store / REQ-TERM-020 AC2: connect-timeout force-close & AC3 pause-while-hidden) -->
3. Reconnection delay is an equal-jitter exponential backoff. <!-- @impl: web-ui/src/stores/terminal-protocol.ts::reconnectBackoffMs --> <!-- @test: web-ui/src/__tests__/stores/terminal-reconnect-backoff.test.ts (reconnectBackoffMs (REQ-TERM-020 AC3): equal-jitter exponential backoff) -->
4. The backoff resets to attempt 1 on a successful open. <!-- @impl: web-ui/src/stores/terminal.ts::connect --> <!-- @test: web-ui/src/__tests__/stores/terminal.test.ts (REQ-TERM-020 AC3: a successful open resets the backoff so a later drop retries from attempt 1) -->
5. The backoff resets to attempt 1 on visibility return. <!-- @impl: web-ui/src/stores/terminal.ts::reconnectOnVisibilityReturn --> <!-- @test: web-ui/src/__tests__/stores/terminal.test.ts (REQ-TERM-020 AC3: visibility return restarts visible disconnected and connecting panes without replacing connected panes) -->
6. The backoff is paused while the page is hidden. <!-- @impl: web-ui/src/stores/terminal.ts::connect --> <!-- @test: web-ui/src/__tests__/stores/terminal-connect-timeout.test.ts (pauses reconnect while hidden and resumes on visibility return) -->
7. Delayed open, close, message and error events from the attempt retired in AC2 cannot mutate a successor or clear its watchdog. <!-- @impl: web-ui/src/stores/terminal.ts::connect --> <!-- @test: web-ui/src/__tests__/stores/terminal-connect-timeout.test.ts (REQ-TERM-020 AC2: delayed timed-out close %s cannot retire a successor attempt) -->

**Constraints:**

- Retry timing resets on successful open and visibility return, and pauses while the document is hidden.
- Normal pending-handshake teardown remains distinct from the stalled-attempt timeout in AC2.

**Priority:** P1

**Dependencies:** [REQ-TERM-003](#req-term-003-automatic-websocket-reconnection-on-transient-failures)

**Verification:** Automated: [terminal.test.ts](../../web-ui/src/__tests__/stores/terminal.test.ts), [terminal-connect-timeout.test.ts](../../web-ui/src/__tests__/stores/terminal-connect-timeout.test.ts), [terminal-reconnect-backoff.test.ts](../../web-ui/src/__tests__/stores/terminal-reconnect-backoff.test.ts)

**Status:** Implemented

---

### REQ-TERM-004: Close code 4503 is authoritative (no retry)

**Intent:** The custom WebSocket close code 4503 is a server-authoritative signal that the session is stopped or stopping. The client must stop retrying and display a "Session stopped" message.

**Applies To:** User

**Acceptance Criteria:**

1. The terminal route sends the dedicated container-stopped close code (4503) when owner-scoped D1 authority reports the session stopped or stopping. <!-- @impl: src/routes/terminal.ts::handleWebSocketUpgrade --> <!-- @test: src/__tests__/routes/terminal-ws.test.ts (REQ-SESSION-012 AC3 / REQ-SEC-020 AC2: D1 %s closes 4503 without probing a healthy SDK container) -->
2. On receiving the container-stopped close code, the frontend immediately moves the terminal into a disconnected state and surfaces a "Session stopped" message. <!-- @impl: web-ui/src/stores/terminal.ts::terminalStore --> <!-- @test: web-ui/src/__tests__/stores/terminal.test.ts (Terminal Store / REQ-TERM-003 (WS reconnect with exponential backoff (reconnectBackoffMs)) / REQ-TERM-004 (WebSocket lifecycle: connect, attach, detach, close-codes 4503/1013) / REQ-TERM-008 (flushWriteBuffer batches xterm writes for performance)) -->
3. The frontend does not retry the connection after receiving the container-stopped close code. <!-- @impl: web-ui/src/stores/terminal.ts::terminalStore --> <!-- @test: web-ui/src/__tests__/stores/terminal.test.ts (Terminal Store / REQ-TERM-003 (WS reconnect with exponential backoff (reconnectBackoffMs)) / REQ-TERM-004 (WebSocket lifecycle: connect, attach, detach, close-codes 4503/1013) / REQ-TERM-008 (flushWriteBuffer batches xterm writes for performance)) -->
4. Network and transient infrastructure close codes 1001, 1006, 1011, 1012, and 1013 retry indefinitely; intentional/normal and otherwise unclassified close codes remain disconnected while persistent state polling resolves final session status. <!-- @impl: web-ui/src/lib/constants.ts::WS_RETRYABLE_CLOSE_CODES --> <!-- @impl: web-ui/src/stores/terminal.ts::terminalStore --> <!-- @test: web-ui/src/__tests__/stores/terminal.test.ts (Terminal Store / REQ-TERM-003 (WS reconnect with exponential backoff (reconnectBackoffMs)) / REQ-TERM-004 (WebSocket lifecycle: connect, attach, detach, close-codes 4503/1013) / REQ-TERM-008 (flushWriteBuffer batches xterm writes for performance)) -->
5. The container-stopped close code is distinct from a 503 HTTP response on the terminal route guard so the two layers can fail independently (defense in depth). <!-- @impl: src/routes/terminal.ts::handleWebSocketUpgrade --> <!-- @test: web-ui/src/__tests__/stores/terminal.test.ts (Terminal Store / REQ-TERM-003 (WS reconnect with exponential backoff (reconnectBackoffMs)) / REQ-TERM-004 (WebSocket lifecycle: connect, attach, detach, close-codes 4503/1013) / REQ-TERM-008 (flushWriteBuffer batches xterm writes for performance)) --> <!-- @test: src/__tests__/routes/terminal-ws.test.ts (REQ-SESSION-012 AC3 / REQ-SEC-020 AC2: D1 %s closes 4503 without probing a healthy SDK container) --> <!-- @test: src/__tests__/routes/terminal-ws.test.ts (returns retryable 1013 without rate-limit use when %s state fails health) -->

**Constraints:**

- 4503 is a private-use WebSocket close code.
- During a newly started session's startup grace window, only the container-stopped close code may transition it to stopped.

**Priority:** P0

**Dependencies:** [REQ-TERM-002](#req-term-002-websocket-connection-to-container-pty), [REQ-SESSION-012](session-lifecycle.md#req-session-012-transport-retry-never-invents-lifecycle-state)

**Verification:** Automated: [terminal.test.ts](../../web-ui/src/__tests__/stores/terminal.test.ts), [terminal-ws.test.ts](../../src/__tests__/routes/terminal-ws.test.ts)

**Status:** Implemented

---

<a id="req-term-005-tab-1-auto-starts-the-configured-agent"></a>
### REQ-TERM-005: Herdr runtime and configured agent startup

**Intent:** An opt-in Herdr Terminal session starts one pinned runtime and bootstraps the configured command once; classic sessions retain direct shell startup.

**Applies To:** User

**Acceptance Criteria:**

1. The built image provides one verified, attributed Herdr runtime with managed non-updating terminal settings. <!-- @impl: Dockerfile::HERDR_VERSION --> <!-- @impl: image/herdr/config.toml::version_check --> <!-- @manual: The container-image workflow verifies the installed Herdr version, managed configuration, executable mode, license, provenance, SBOM, and vulnerability scan. -->
2. Each Herdr session starts or attaches to one deterministic private runtime, including at the maximum session-ID length. <!-- @impl: image/herdr/codeflare-herdr-terminal::prepare_runtime --> <!-- @test: host/__tests__/herdr-launcher.test.js (rejects malformed session identity before invoking Herdr) --> <!-- @test: host/__tests__/herdr-launcher.test.js (keeps the maximum-length session client socket within the Linux path limit) -->
3. Classic sessions never start or stop Herdr. <!-- @impl: host/src/server.ts::TERMINAL_MODE --> <!-- @test: host/__tests__/terminal-mode.test.js (defaults missing and invalid values to classic login Bash) -->
4. Ordinary configured launches require bounded agent or process detection before bootstrap readiness. <!-- @impl: image/herdr/codeflare-herdr-terminal::bootstrap --> <!-- @test: host/__tests__/herdr-launcher.test.js (submits fixed commands and waits for expected detection) -->
5. Bash or empty configuration remains a plain shell. <!-- @impl: image/herdr/codeflare-herdr-terminal::bootstrap --> <!-- @test: host/__tests__/herdr-launcher.test.js (leaves Bash untouched and maps ordinary TUI commands without shell interpolation) -->
6. Later Herdr tabs and panes open plain Bash instead of repeating Codeflare agent autostart. <!-- @impl: image/herdr/codeflare-herdr-terminal::prepare_runtime --> <!-- @impl: entrypoint.sh::configure_tab_autostart --> <!-- @manual: In integration, start a configured agent, open a new Herdr tab and pane, and confirm each new shell is plain Bash. -->

**Constraints:**

- Herdr is pinned to v0.9.5, commit `2ecf19a92fc3a7fff75b6ce3655ef04f4625ec01`, with Linux x86-64 SHA-256 `14d9e8bc8b4a9e0118d77c32266f76d461f09b40342eb23752960bd89f59929d` and Apache-2.0 attribution.
- The launcher validates `SESSION_ID`, derives only `cf-<SESSION_ID>`, reads only `TAB_CONFIG` entry `1`, exports `TERMINAL_APP_STARTED=1`, and uses mode-0700 state under `/run/codeflare/herdr/<SESSION_ID>`.
- Herdr processes and runtime artifacts remain local; only [REQ-TERM-033](#req-term-033-durable-herdr-structural-session-recovery) snapshots enter R2, and no private Herdr interface reaches Worker routes.
- Startup maps reviewed values to fixed commands and never interpolates browser or `TAB_CONFIG` text into a shell command.
- Pi starts natively; ordinary Start does not configure a Chat handoff surface. <!-- @test: src/__tests__/routes/container-lifecycle.test.ts (REQ-AGENT-272 AC1: ordinary Herdr Pi Start does not configure a handoff surface) -->

**Priority:** P0

**Dependencies:** [REQ-TERM-002](#req-term-002-websocket-connection-to-container-pty), [REQ-SESSION-003](session-lifecycle.md#req-session-003-r2-bucket-mounted-and-synced-on-start), [REQ-STOR-004](storage.md#req-stor-004-initial-sync-restores-files-on-container-start)

**Verification:** Automated: [herdr-launcher.test.js](../../host/__tests__/herdr-launcher.test.js), [terminal-mode.test.js](../../host/__tests__/terminal-mode.test.js); Manual: [REQ-TERM-005 procedure](../../documentation/lanes/terminal-and-ide.md#req-term-005-manual-qualification)

**Status:** Implemented

---

### REQ-TERM-035: Terminal readiness follows mode and workspace

**Intent:** Prewarm settlement follows the immutable terminal mode while Browser IDE workspaces remain independent from the host terminal runtime.

**Applies To:** User

**Acceptance Criteria:**

1. Terminal prewarm preserves the existing outer Session and adoption flow. <!-- @impl: host/src/server.ts::beginSettlementWhenReady --> <!-- @manual: In integration, confirm both stamped modes adopt the prewarmed outer Session. -->
2. Herdr requires its launch-mode bootstrap before readiness, including at the 20-second timeout when first output or settlement is incomplete. <!-- @impl: host/src/server.ts::beginSettlementWhenReady --> <!-- @impl: host/src/server.ts::PREWARM_TIMEOUT_MS --> <!-- @impl: host/src/terminal-mode.ts::isPrewarmTimeoutReady --> <!-- @test: host/__tests__/terminal-mode.test.js (REQ-AGENT-003 AC6 / REQ-TERM-035 AC2: Herdr timeout readiness requires bootstrap) -->
3. Classic normally settles after first output; its 20-second fallback becomes ready even without first output or settlement. <!-- @impl: host/src/server.ts::beginSettlementWhenReady --> <!-- @impl: host/src/server.ts::PREWARM_TIMEOUT_MS --> <!-- @test: host/__tests__/terminal-mode.test.js (REQ-AGENT-003 AC7: classic timeout readiness is unconditional) --> <!-- @manual: In integration, confirm classic settles from first PTY output and remains reachable after the timeout fallback. -->
4. VS Code workspaces start no Herdr runtime and retain existing Browser IDE terminal profiles. <!-- @impl: host/src/server.ts::SESSION_WORKSPACE --> <!-- @test: host/__tests__/workspace-readiness.test.js (never constructs, inserts, or starts a host Session for VS Code) -->
5. An expired Herdr prewarm without completed bootstrap terminates the terminal host for container recovery instead of remaining indefinitely in preparation. <!-- @impl: host/src/server.ts::server.listen --> <!-- @impl: host/src/prewarm-readiness.ts::handlePrewarmOrphanExpiry --> <!-- @test: host/__tests__/prewarm-orphan-expiry.test.js (REQ-TERM-035 AC5: orphan expiry terminates unbootstrapped Herdr after cleanup) -->
6. Fresh Herdr Pi startup uses a ten-second deadline for starting live-readiness polling iterations; bounded checks already in progress may finish later. If live evidence is unsupported or unavailable, normal process detection remains sufficient. <!-- @impl: image/herdr/codeflare-herdr-terminal::run_agent --> <!-- @impl: image/herdr/codeflare-herdr-terminal::wait_for_live_pi --> <!-- @impl: image/herdr/codeflare-herdr-terminal::supports_pi_live_readiness --> <!-- @test: host/__tests__/herdr-launcher.test.js (waits for live Pi integration on a fresh start) --> <!-- @test: host/__tests__/herdr-launcher.test.js (uses regular fresh Pi startup when pinned live readiness fails) --> <!-- @test: host/__tests__/herdr-launcher.test.js (uses regular fresh Pi startup when native readiness version changes) --> <!-- @test: host/__tests__/herdr-launcher.test.js (uses regular fresh Pi startup when the native readiness probe hangs) -->
7. Outside timeout fallback, readiness follows a fixed 1.5-second settlement after mode-specific readiness conditions are met. <!-- @impl: host/src/server.ts::PREWARM_SETTLE_MS --> <!-- @impl: host/src/server.ts::server.listen --> <!-- @manual: In integration, confirm normal-path readiness waits for fixed settlement in both modes. -->

**Constraints:**

- Readiness uses the persisted session stamp rather than current preferences.

**Priority:** P0

**Dependencies:** [REQ-TERM-005](#req-term-005-herdr-runtime-and-configured-agent-startup), [REQ-SESSION-015](session-lifecycle.md#req-session-015-container-port-readiness-gating-with-pre-warm-pre-condition)

**Verification:** Automated: [herdr-launcher.test.js](../../host/__tests__/herdr-launcher.test.js), [prewarm-orphan-expiry.test.js](../../host/__tests__/prewarm-orphan-expiry.test.js), [terminal-mode.test.js](../../host/__tests__/terminal-mode.test.js), [workspace-readiness.test.js](../../host/__tests__/workspace-readiness.test.js); Manual: [REQ-TERM-035 procedure](../../documentation/lanes/terminal-and-ide.md#req-term-035-manual-qualification), [Both mode fixed settlement acceptance](../../documentation/lanes/terminal-and-ide.md#both-mode-fixed-settlement-acceptance)

**Status:** Implemented

---

### REQ-TERM-006: Herdr owns in-session terminal topology

**Intent:** In sessions stamped Herdr, users create tabs, Bash shells, panes, splits, and workspaces inside Herdr rather than through duplicate Codeflare controls.

**Applies To:** User

**Acceptance Criteria:**

1. Codeflare renders no per-session terminal tab bar or within-session tiling controls for a Herdr session. <!-- @impl: web-ui/src/components/TerminalArea.tsx::TerminalArea --> <!-- @test: web-ui/src/__tests__/components/TerminalArea.test.tsx (renders one Herdr surface without classic tabs or tiling controls) -->
2. The official Herdr client receives keyboard, mouse, focus, and resize input through the existing terminal surface. <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (REQ-TERM-011 / REQ-TERM-030 AC3: changes focus without reconnecting the terminal) --> <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (resize handling) -->
3. Herdr-created tabs and panes start plain Bash unless the user explicitly launches another command. <!-- @impl: image/herdr/codeflare-herdr-terminal::prepare_runtime --> <!-- @test: host/__tests__/herdr-launcher.test.js (leaves Bash untouched and maps ordinary TUI commands without shell interpolation) -->
4. Browser disconnect preserves the outer PTY and named Herdr runtime while the container remains alive. <!-- @impl: host/src/session.ts::Session --> <!-- @manual: In integration, disconnect and reconnect the browser while the container remains alive and confirm the same Herdr tabs, panes, and running processes remain. -->
5. Terminal and container lifecycle shutdowns stop the named Herdr runtime without orphan descendants; unsuccessful or timed-out cleanup remains an observable failure, not physical-cleanup proof, while other local cleanup is still attempted. <!-- @impl: host/src/session.ts::kill --> <!-- @impl: host/src/server.ts::stopTerminalRuntime --> <!-- @impl: entrypoint.sh::shutdown_handler --> <!-- @test: host/__tests__/session-wire-protocol.test.js (kill() invokes the injected terminal-runtime cleanup exactly once) --> <!-- @test: host/__tests__/herdr-launcher.test.js (stops only the deterministic named runtime) --> <!-- @manual: In integration, stop and delete a Terminal session and confirm no named Herdr runtime or descendants remain. --> <!-- @test: host/__tests__/session-wire-protocol.test.js (REQ-TERM-006 AC5: failed runtime stop remains observable after local PTY and client cleanup) --> <!-- @test: host/__tests__/session-manager.test.js (REQ-TERM-006 AC5: shutdown attempts other terminal cleanups but retains and reports a failed runtime) --> <!-- @test: host/__tests__/herdr-launcher.test.js (REQ-TERM-006 AC5: exposes unsuccessful named-runtime stop status) -->
6. Repeated Herdr client exits reattach while the named server remains healthy. <!-- @impl: image/herdr/codeflare-herdr-terminal::supervise_client --> <!-- @test: host/__tests__/herdr-launcher.test.js (reattaches after repeated client exits while the Herdr server remains healthy) -->

**Constraints:**

- Classic is a complete independent terminal mode, not a second topology layer inside a Herdr session.
- Codeflare adds no browser Herdr protocol.
- Browser IDE integrated terminals remain outside this runtime.

**Priority:** P0

**Dependencies:** [REQ-TERM-001](#req-term-001-terminal-surface-count-follows-session-mode), [REQ-TERM-002](#req-term-002-websocket-connection-to-container-pty)

**Verification:** Automated: [session-manager.test.js](../../host/__tests__/session-manager.test.js), [herdr-launcher.test.js](../../host/__tests__/herdr-launcher.test.js), [session-wire-protocol.test.js](../../host/__tests__/session-wire-protocol.test.js), [TerminalArea.test.tsx](../../web-ui/src/__tests__/components/TerminalArea.test.tsx), [useTerminal.test.ts](../../web-ui/src/__tests__/hooks/useTerminal.test.ts); Manual: [REQ-TERM-006 procedure](../../documentation/lanes/terminal-and-ide.md#req-term-006-manual-qualification)

**Status:** Implemented

---

### REQ-TERM-033: Durable Herdr structural session recovery

**Intent:** A Herdr session can reconstruct its terminal topology after container replacement without persisting terminal output or pretending arbitrary processes survived.

**Applies To:** User

**Acceptance Criteria:**

1. Herdr writes its official structural session snapshot beneath R2-synced private home metadata, while sockets, locks, logs and other runtime state remain under the ephemeral runtime root. <!-- @impl: image/herdr/codeflare-herdr-terminal::prepare_runtime --> <!-- @test: host/__tests__/herdr-launcher.test.js (keeps the maximum-length session client socket within the Linux path limit) -->
2. Normal home restore makes the snapshot available before Herdr prewarm. <!-- @test: host/__tests__/entrypoint-managed-curation.test.js (REQ-TERM-033 AC2: production release follows restored snapshot bytes and failed policy never releases) --> <!-- @impl: host/src/server.ts::waitForInitFlag --> <!-- @test: host/__tests__/repository-restore-order.test.js (REQ-TERM-033 AC2: real host prewarm waits for restored snapshot bytes and the init flag) -->
3. Structural restore may recover workspaces, tabs, panes, layout, cwd, focus and supported agent references, not live processes or output. <!-- @impl: image/herdr/codeflare-herdr-terminal::wait_for_restored_agent --> <!-- @test: host/__tests__/herdr-launcher.test.js (falls back to persisted agent metadata when Pi lifecycle readiness is unavailable) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#req-term-033-manual-qualification -->
4. Pane history, client and API sockets, updater state, logs, and user-edited Herdr configuration remain excluded from R2. <!-- @impl: entrypoint.sh::RCLONE_FILTERS_COMMON --> <!-- @test: host/__tests__/entrypoint-rclone-filters.test.js (persists only Herdr structural session snapshots under .codeflare) -->
5. For ordinary native Pi restore, readiness waits for resumed Pi sessions to load their transcripts and establish live lifecycle authority. <!-- @impl: image/herdr/codeflare-herdr-terminal::wait_for_live_pi --> <!-- @test: host/__tests__/herdr-launcher.test.js (waits for live Pi integration before completing restored bootstrap) -->
6. Restored metadata retains the compatibility path to readiness when the versioned Pi signal is unavailable or live Pi readiness fails within the bounded wait. <!-- @impl: image/herdr/codeflare-herdr-terminal::wait_for_restored_agent --> <!-- @test: host/__tests__/herdr-launcher.test.js (falls back to persisted agent metadata when Pi lifecycle readiness is unavailable) --> <!-- @test: host/__tests__/herdr-launcher.test.js (falls back to persisted metadata when pinned Pi live readiness fails) -->
7. Normal periodic, manual and final sync carry later snapshots to R2 without a separate upload channel. <!-- @impl: entrypoint.sh::RCLONE_FILTERS_COMMON --> <!-- @test: host/__tests__/entrypoint-rclone-filters.test.js (persists only Herdr structural session snapshots under .codeflare) -->

**Constraints:**

- Snapshot durability follows existing 15-minute bisync, explicit Sync and final-sync boundaries; abrupt loss may discard changes since the last successful sync.
- `session-history.json` stays excluded: terminal output may contain prompts/credentials/tokens/command output.
- Recovery uses the pinned Herdr runtime’s official snapshot format; Codeflare defines no parallel topology schema.
- Only the current Herdr session’s Pi binding can sync beside the snapshot; writer tickets, receipts, and output do not.
- Herdr Chat handoff and its planned [REQ-TERM-048](#req-term-048-managed-herdr-pi-writer-restore) restore path are deferred; ordinary native restore remains in scope.

**Priority:** P0

**Dependencies:** [REQ-TERM-005](#req-term-005-herdr-runtime-and-configured-agent-startup), [REQ-STOR-002](storage.md#req-stor-002-file-persistence-across-sessions), [REQ-STOR-004](storage.md#req-stor-004-initial-sync-restores-files-on-container-start)

**Verification:** Automated: [entrypoint-rclone-filters.test.js](../../host/__tests__/entrypoint-rclone-filters.test.js), [herdr-launcher.test.js](../../host/__tests__/herdr-launcher.test.js), [repository-restore-order.test.js](../../host/__tests__/repository-restore-order.test.js), [entrypoint-managed-curation.test.js](../../host/__tests__/entrypoint-managed-curation.test.js); Manual: [REQ-TERM-033 procedure](../../documentation/lanes/terminal-and-ide.md#req-term-033-manual-qualification)

**Status:** Implemented

---

### REQ-TERM-048: Managed Herdr Pi writer restore

**Intent:** Preserve the configured managed Pi pane and prevent a competing writer during legacy restore.

**Applies To:** User

**Acceptance Criteria:**

1. Normal Stop preserves the verified managed Pi role in its original pane, independently of focus. If a saved Pi session lacks a verified managed role, use legacy native restore and refuse Chat for that generation. <!-- @impl: image/herdr/codeflare-herdr-terminal::verify_managed_restore --> <!-- @manual: documentation/lanes/terminal-and-ide.md#future-herdr-handoff-qualification -->
2. Managed Chat-first bootstrap waits for the selected primary pane topology without launching a native writer. <!-- @impl: image/herdr/codeflare-herdr-terminal::bootstrap --> <!-- @test: host/__tests__/herdr-launcher.test.js (REQ-TERM-048 AC2: Chat-first waits for the primary pane without starting native Pi) -->

**Constraints:**

- Herdr Chat handoff is deferred.
- Herdr topology readiness does not establish Chat writer readiness.

**Priority:** P0

**Dependencies:** [REQ-TERM-033](#req-term-033-durable-herdr-structural-session-recovery)

**Verification:** Automated: [Herdr launcher suite (AC2)](../../host/__tests__/herdr-launcher.test.js); Manual: [Deferred Herdr restore checks (AC1)](../../documentation/lanes/terminal-and-ide.md#future-herdr-handoff-qualification)

**Status:** Planned

---

<a id="req-term-007-tiling-layouts-2-split-3-split-4-grid"></a>
### REQ-TERM-007: Classic topology remains available

**Intent:** Sessions stamped classic retain the proven Codeflare tab, process-label, saved-layout, and tiling experience.

**Applies To:** User

**Acceptance Criteria:**

1. Classic session state owns up to six canonical ordered tabs and active-tab identity. <!-- @impl: web-ui/src/stores/session-tabs.ts::initializeTerminalsForSession --> <!-- @impl: web-ui/src/stores/session-tabs.ts::reorderTerminalTabs --> <!-- @test: web-ui/src/__tests__/stores/session-tabs.test.ts (REQ-TERM-007 AC1: rejects invalid and duplicate persisted terminal IDs) -->
2. Regardless of Dashboard mode, stopped Classic sessions resume with only tab `1` active and no tiling, while returning to a live session preserves its tabs, active tab and split. <!-- @impl: web-ui/src/stores/session.ts::startSession --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (REQ-TERM-007 AC2: Resume resets only the stopped Classic session to tab one (tiled: %s)) --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (REQ-TERM-007 AC2: Dashboard return keeps the running Classic split and active tab) -->
3. Classic terminal view exposes the established tab bar, manual Bash-tab action, drag ordering, and tiling controls. <!-- @impl: web-ui/src/components/TerminalArea.tsx::TerminalArea --> <!-- @test: web-ui/src/__tests__/components/TerminalArea.test.tsx (renders classic tabs and tiling controls) -->
4. Herdr terminal view suppresses Codeflare topology controls. <!-- @impl: web-ui/src/components/TerminalArea.tsx::TerminalArea --> <!-- @test: web-ui/src/__tests__/components/TerminalArea.test.tsx (renders one Herdr surface without classic tabs or tiling controls) -->
5. Classic right-click paste preserves existing permission behavior. <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (should read clipboard on right-click when clipboardAccess is enabled) -->
6. Classic mobile gestures preserve buffer-authoritative scrolling and keyboard-open navigation. <!-- @impl: web-ui/src/lib/touch-gestures.ts::attachSwipeGestures --> <!-- @test: web-ui/src/__tests__/lib/touch-gestures.test.ts (scrolls the buffer on vertical swipe when keyboard is closed) -->
7. Valid process labels update only the targeted classic outer tab. <!-- @impl: web-ui/src/stores/session-tabs.ts::updateTerminalLabel --> <!-- @test: web-ui/src/__tests__/stores/update-terminal-label.test.ts (REQ-TERM-009 AC2: only mutates the targeted terminalId, leaves siblings untouched) -->

**Constraints:**

- The `codeflare:terminalsPerSession` state survives page reloads, not a new Start of a stopped Classic session.
- Absent state initializes defaults.
- On page load, a supported saved layout compatible with the normalized tab count remains enabled; an unknown or incompatible layout resolves to disabled tabbed mode. <!-- @impl: web-ui/src/stores/session-tabs.ts::normalizeSessionTerminals --> <!-- @impl: web-ui/src/stores/tiling.ts::getTilingForSession --> <!-- @test: web-ui/src/__tests__/stores/session-tabs.test.ts (REQ-TERM-007 AC2: disables an invalid persisted tiling layout) --> <!-- @test: web-ui/src/__tests__/stores/session-tabs.test.ts (REQ-TERM-007 AC2: disables a persisted layout incompatible with validated tabs) --> <!-- @test: web-ui/src/__tests__/stores/tiling.test.ts (Tiling Module - Pure Helpers / REQ-TERM-007 (tiling layout selection, compatibility check, best-fit-for-tab-count, setTilingLayout)) -->
- Herdr sessions never read that state as topology authority.

**Priority:** P2

**Dependencies:** [REQ-TERM-006](#req-term-006-herdr-owns-in-session-terminal-topology)

**Verification:** Automated: [session.test.ts](../../web-ui/src/__tests__/stores/session.test.ts), [session-tabs.test.ts](../../web-ui/src/__tests__/stores/session-tabs.test.ts), [tiling.test.ts](../../web-ui/src/__tests__/stores/tiling.test.ts), [TerminalArea.test.tsx](../../web-ui/src/__tests__/components/TerminalArea.test.tsx), [useTerminal.test.ts](../../web-ui/src/__tests__/hooks/useTerminal.test.ts), [touch-gestures.test.ts](../../web-ui/src/__tests__/lib/touch-gestures.test.ts), [update-terminal-label.test.ts](../../web-ui/src/__tests__/stores/update-terminal-label.test.ts), [Layout.test.tsx](../../web-ui/src/__tests__/components/Layout.test.tsx)

**Status:** Implemented

---

<a id="req-term-030-tiled-pane-focus-lifecycle"></a>
### REQ-TERM-030: Herdr owns inner pane focus lifecycle

**Intent:** Focus changes inside an opt-in Herdr session belong to Herdr; classic retains Codeflare outer-pane focus, and MultiView coordinates focus among backend-session surfaces.

**Applies To:** User

**Acceptance Criteria:**

1. Codeflare has no inner pane focus model for a Herdr session. <!-- @impl: web-ui/src/components/TerminalArea.tsx::TerminalArea --> <!-- @test: web-ui/src/__tests__/components/TerminalArea.test.tsx (renders one Herdr surface without classic tabs or tiling controls) -->
2. Classic focus remains attached to visible outer terminal tabs or tiles. <!-- @impl: web-ui/src/components/TerminalTabs.tsx::TerminalTabs --> <!-- @test: web-ui/src/__tests__/components/TerminalTabs.test.tsx (REQ-TERM-007 AC1: exposes tab semantics and selects adjacent tabs with arrow keys) -->
3. MultiView focus moves among mounted backend-session surfaces without remounting or reconnecting them. <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> <!-- @impl: web-ui/src/components/TerminalArea.tsx::TerminalArea --> <!-- @impl: web-ui/src/components/TerminalGrid.tsx::TerminalGrid --> <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (REQ-TERM-011 / REQ-TERM-030 AC3: changes focus without reconnecting the terminal) -->

**Constraints:**

None.

**Priority:** P2

**Dependencies:** [REQ-TERM-006](#req-term-006-herdr-owns-in-session-terminal-topology), [REQ-TERM-012](#req-term-012-multiview-virtual-session-workspace)

**Verification:** Automated: [TerminalArea.test.tsx](../../web-ui/src/__tests__/components/TerminalArea.test.tsx), [TerminalTabs.test.tsx](../../web-ui/src/__tests__/components/TerminalTabs.test.tsx), [useTerminal.test.ts](../../web-ui/src/__tests__/hooks/useTerminal.test.ts)

**Status:** Implemented

---

### REQ-TERM-008: Write batching at 30fps

**Intent:** Rapid WebSocket messages are coalesced into terminal writes at roughly 30fps to reduce rendering overhead while keeping interactive feedback responsive; this is a scheduling intent, not a measured human-perception guarantee.

**Applies To:** User

**Acceptance Criteria:**

1. Incoming output remains ordered and separate for each session and terminal. <!-- @impl: web-ui/src/stores/terminal.ts::terminalStore --> <!-- @test: web-ui/src/__tests__/stores/terminal.test.ts (Terminal Store / REQ-TERM-003 (WS reconnect with exponential backoff (reconnectBackoffMs)) / REQ-TERM-004 (WebSocket lifecycle: connect, attach, detach, close-codes 4503/1013) / REQ-TERM-008 (flushWriteBuffer batches xterm writes for performance)) -->
2. A flush is scheduled on a fixed cadence corresponding to roughly 30 frames per second so render passes are bounded even under burst output. <!-- @impl: web-ui/src/stores/terminal.ts::terminalStore --> <!-- @test: web-ui/src/__tests__/stores/terminal.test.ts (Terminal Store / REQ-TERM-003 (WS reconnect with exponential backoff (reconnectBackoffMs)) / REQ-TERM-004 (WebSocket lifecycle: connect, attach, detach, close-codes 4503/1013) / REQ-TERM-008 (flushWriteBuffer batches xterm writes for performance)) -->
3. When the viewport permits writing, each flush concatenates complete queued units into one write up to the 65,536-character slice budget, allowing the final whole unit to exceed it; remaining units wait for later ticks. <!-- @impl: web-ui/src/stores/terminal.ts::terminalStore --> <!-- @test: web-ui/src/__tests__/stores/terminal.test.ts (Terminal Store / REQ-TERM-003 (WS reconnect with exponential backoff (reconnectBackoffMs)) / REQ-TERM-004 (WebSocket lifecycle: connect, attach, detach, close-codes 4503/1013) / REQ-TERM-008 (flushWriteBuffer batches xterm writes for performance)) --> <!-- @impl: web-ui/src/stores/terminal-output.ts::flushWriteBuffer --> <!-- @test: web-ui/src/__tests__/stores/terminal.test.ts (REQ-TERM-014 AC3: releases the hold in bounded slices and re-defers when the reader scrolls up mid-release) -->
4. Queued output or an incomplete synchronized frame schedules one pending 33 ms flush per terminal; further arrivals do not schedule another. <!-- @impl: web-ui/src/stores/terminal-output.ts::flushWriteBuffer --> <!-- @test: web-ui/src/__tests__/stores/terminal.test.ts (Terminal Store / REQ-TERM-003 (WS reconnect with exponential backoff (reconnectBackoffMs)) / REQ-TERM-004 (WebSocket lifecycle: connect, attach, detach, close-codes 4503/1013) / REQ-TERM-008 (flushWriteBuffer batches xterm writes for performance)) -->
5. Each flush rechecks scrollback ownership before writing, defers while the user is reading, and schedules remaining output or pending frame assembly for another 33ms tick. This batching cadence aims to keep interactive feedback responsive without asserting a human-perception threshold or observed end-to-end latency. <!-- @impl: web-ui/src/stores/terminal-output.ts::flushWriteBuffer --> <!-- @manual -->
6. Disposing a terminal cancels its pending flush without cancelling other terminals' output. <!-- @impl: web-ui/src/stores/terminal.ts::terminalStore --> <!-- @manual -->

**Constraints:**

- Batching and disposal use independent terminal identities as described in [Batching feedback and disposal](../../documentation/lanes/terminal-and-ide.md#req-term-008-manual-qualification).
- Track programmatic post-write scroll adjustments separately; never classify them as user-initiated scroll resets.

**Priority:** P1

**Dependencies:** [REQ-TERM-002](#req-term-002-websocket-connection-to-container-pty)

**Verification:** Automated: [terminal.test.ts](../../web-ui/src/__tests__/stores/terminal.test.ts); Manual: [REQ-TERM-008 procedure](../../documentation/lanes/terminal-and-ide.md#req-term-008-manual-qualification)

**Status:** Implemented

---

<a id="req-term-009-process-name-detection-via-control-messages"></a>
### REQ-TERM-009: Process-label ownership follows terminal mode

**Intent:** Classic keeps outer process labels, while Herdr sessions label the one outer surface by backend session identity and leave inner process and agent state to Herdr.

**Applies To:** User

**Acceptance Criteria:**

1. Herdr sessions do not present the outer client process as inner pane or agent state. <!-- @impl: web-ui/src/stores/terminal.ts::connect --> <!-- @test: web-ui/src/__tests__/stores/terminal-control-message.test.ts (REQ-TERM-009 AC1: suppresses process-name callbacks when outer labels are disabled) -->
2. Classic sessions apply validated process identity updates only to the targeted outer tab. <!-- @impl: web-ui/src/stores/terminal-protocol.ts::parseControlMessage --> <!-- @impl: web-ui/src/stores/session-tabs.ts::updateTerminalLabel --> <!-- @test: web-ui/src/__tests__/stores/terminal-control-message.test.ts (REQ-TERM-009 AC2: routes a non-empty string process name to the process-name kind) --> <!-- @test: web-ui/src/__tests__/stores/update-terminal-label.test.ts (REQ-TERM-009 AC2: only mutates the targeted terminalId, leaves siblings untouched) -->
3. Session cards retain their configured agent icon. <!-- @impl: web-ui/src/components/SessionStatCard.tsx::SessionStatCard --> <!-- @impl: web-ui/src/lib/terminal-config.ts::AGENT_ICON_MAP --> <!-- @test: web-ui/src/__tests__/components/SessionStatCard.test.tsx (REQ-TERM-009 AC3: session cards expose their distinct configured agent glyphs) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#unified-dashboard-acceptance -->
4. Classic terminal tabs expose outer process labels while the Herdr surface suppresses classic tabs. <!-- @impl: web-ui/src/components/TerminalTabs.tsx::resolveTabLabel --> <!-- @impl: web-ui/src/components/TerminalArea.tsx::TerminalArea --> <!-- @test: web-ui/src/__tests__/components/TerminalArea.test.tsx (renders one Herdr surface without classic tabs or tiling controls) -->
5. Unknown control messages and raw terminal bytes remain raw terminal data. <!-- @impl: web-ui/src/stores/terminal-protocol.ts::parseControlMessage --> <!-- @test: web-ui/src/__tests__/stores/terminal-control-message.test.ts (REQ-TERM-009 AC5: an unknown control type (e.g. pong) is treated as raw) --> <!-- @test: web-ui/src/__tests__/stores/terminal-control-message.test.ts (REQ-TERM-009 AC5: raw terminal output does not invoke the process-name callback) -->
6. On Dashboard and switcher cards, the Pi glyph matches summary icon scale and uses the selected accent on neutral cards or the card text color on accent fills. <!-- @impl: web-ui/src/styles/session-stat-card.css::.stat-card.session-stat-card --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (checkSessionCard) -->

**Constraints:**

None.

**Priority:** P1

**Dependencies:** [REQ-TERM-002](#req-term-002-websocket-connection-to-container-pty), [REQ-TERM-006](#req-term-006-herdr-owns-in-session-terminal-topology)

**Verification:** Automated: [terminal-control-message.test.ts](../../web-ui/src/__tests__/stores/terminal-control-message.test.ts), [update-terminal-label.test.ts](../../web-ui/src/__tests__/stores/update-terminal-label.test.ts), [SessionStatCard.test.tsx](../../web-ui/src/__tests__/components/SessionStatCard.test.tsx), [TerminalArea.test.tsx](../../web-ui/src/__tests__/components/TerminalArea.test.tsx), [packaged Dashboard](../../scripts/ci/smoke-pi-web-system-rows.mjs); Manual: [Compare session icons](../../documentation/lanes/terminal-and-ide.md#unified-dashboard-acceptance)

**Status:** Implemented

---

## Visible workspaces, focus and rendering compatibility

### REQ-TERM-011: Visible terminal panes own WebSocket connections

**Intent:** Restrict terminal attachments to the current browser workspace so hidden sessions cannot send stale resize or input traffic.

**Applies To:** User

**Acceptance Criteria:**

1. Dashboard view opens zero terminal WebSocket connections even when sessions are running or initializing. <!-- @impl: web-ui/src/stores/terminal-workspace.ts::setDashboardWorkspace --> <!-- @test: web-ui/src/__tests__/components/TerminalArea.test.tsx (REQ-TERM-011: renders no terminal panes on Dashboard even when sessions are running) -->
2. Single-session view opens exactly one terminal WebSocket for the visible backend session surface: Herdr uses internal terminal ID `1`, while a classic single surface uses the selected classic terminal (`1`, `2`, or `3` as applicable), following the session's immutable terminal mode. <!-- @impl: web-ui/src/stores/terminal-workspace.ts::setSingleSessionWorkspace --> <!-- @impl: web-ui/src/components/TerminalArea.tsx::TerminalArea --> <!-- @test: web-ui/src/__tests__/stores/terminal-workspace.test.ts (REQ-TERM-011: single-session workspace exposes exactly one visible pane) -->
3. Running sessions outside the visible workspace have no connected terminal side effects except one parked pane receiving output. Dashboard never opens or reconnects its socket. <!-- @test: web-ui/src/__tests__/stores/terminal.test.ts (keeps only the parked socket past Dashboard disconnect and suppresses its input and resize) --> <!-- @test: web-ui/src/__tests__/stores/terminal.test.ts (defers reconnect when a parked Terminal loses its socket) --> <!-- @impl: web-ui/src/components/TerminalArea.tsx::TerminalArea --> <!-- @test: web-ui/src/__tests__/components/TerminalArea.test.tsx (TerminalArea) -->
4. Leaving the visible set disposes local panes without stopping their PTYs, except one connected untiled Classic or single Herdr pane retained by Dashboard. <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (retains one mounted Terminal pane on Dashboard and discards it on %s) --> <!-- @impl: web-ui/src/hooks/useTerminal.ts::canConnect --> <!-- @impl: web-ui/src/stores/terminal.ts::disposeLocalTerminal --> <!-- @test: web-ui/src/__tests__/stores/terminal.test.ts (Terminal Store / REQ-TERM-003 (WS reconnect with exponential backoff (reconnectBackoffMs)) / REQ-TERM-004 (WebSocket lifecycle: connect, attach, detach, close-codes 4503/1013) / REQ-TERM-008 (flushWriteBuffer batches xterm writes for performance)) -->
5. Changing session or generation, explicit Stop, or leaving the document discards the retained pane. Dashboard navigation after Kill keeps it parked until authoritative exit under [REQ-SESSION-038 AC7](session-lifecycle.md#req-session-038-user-can-force-kill-a-session-container). <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (retains one mounted Terminal pane on Dashboard and discards it on %s) --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (REQ-SESSION-006: dropdown %s returns to Dashboard before the request settles) -->
6. Session indicators distinguish container-running state from visible-terminal-connected state. <!-- @impl: web-ui/src/components/SessionStatCard.tsx::dotVariant --> <!-- @test: web-ui/src/__tests__/components/SessionStatCard.test.tsx (SessionStatCard) -->
7. A Host-confirmed Code handoff may attach one rendered destination pane in the current session and generation before reveal, without hidden input, resize, or resize-authority claims. Other hidden panes do not attach. <!-- @impl: web-ui/src/components/TerminalArea.tsx::TerminalArea --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (keeps Vibe visible after Host confirms Code until its terminal attaches) --> <!-- @impl: web-ui/src/stores/terminal.ts::connect --> <!-- @test: web-ui/src/__tests__/stores/terminal.test.ts (suppresses hidden Code input, focus and resize on the wire, including after reconnect) --> <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (reveals a prepared Code attachment without a hidden or duplicate initial resize) -->

**Constraints:**

- Do not open sockets for hidden panes except the single destination pane during a confirmed Code handoff.
- Dashboard status must remain a polling/storage concern and must not depend on terminal component side effects.

**Priority:** P0

**Dependencies:** [REQ-TERM-002](#req-term-002-websocket-connection-to-container-pty), [REQ-TERM-003](#req-term-003-automatic-websocket-reconnection-on-transient-failures)

**Verification:** Automated: [Layout.test.tsx](../../web-ui/src/__tests__/components/Layout.test.tsx), [SessionStatCard.test.tsx](../../web-ui/src/__tests__/components/SessionStatCard.test.tsx), [TerminalArea.test.tsx](../../web-ui/src/__tests__/components/TerminalArea.test.tsx), [useTerminal.test.ts](../../web-ui/src/__tests__/hooks/useTerminal.test.ts), [terminal-workspace.test.ts](../../web-ui/src/__tests__/stores/terminal-workspace.test.ts), [terminal.test.ts](../../web-ui/src/__tests__/stores/terminal.test.ts)

**Status:** Implemented

---

### REQ-TERM-049: Shared workspace startup progress

**Intent:** Distinguish environment preparation and surface loading from a workspace ready to open.

**Applies To:** User

**Acceptance Criteria:**

1. One Syncing workspace row stays active through verification, then progresses to Preparing environment. <!-- @impl: web-ui/src/components/InitProgress.tsx::InitProgressComponent --> <!-- @test: web-ui/src/__tests__/components/InitProgress.test.tsx (keeps a single workspace sync row active through verification) -->
2. Loading Vibes shows a one-decimal timer during the wait and freezes it in success green at Open. If no wait was observed, the row shows no duration. <!-- @impl: web-ui/src/components/InitProgress.tsx::InitProgressComponent --> <!-- @test: web-ui/src/__tests__/components/InitProgress.test.tsx (counts elapsed Chat preparation without showing Ready or Open prematurely) --> <!-- @test: web-ui/src/__tests__/components/InitProgress.test.tsx (keeps all five rows through a fast %s transition) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#choose-the-starting-writer -->
3. The loading hero spins during Loading Vibes unless reduced motion is requested. <!-- @impl: web-ui/src/components/InitProgress.tsx::InitProgressComponent --> <!-- @manual: documentation/lanes/terminal-and-ide.md#choose-the-starting-writer -->
4. The Loading Vibes row uses an accent background and spinner and switches to success styling when Open becomes available. <!-- @impl: web-ui/src/styles/init-progress.css::.init-progress-stage--active --> <!-- @manual: documentation/lanes/terminal-and-ide.md#choose-the-starting-writer -->
5. A matching Ready response for a Chat start supplies the runtime generation and revision for Chat status observation without waiting for the next session-list poll. <!-- @impl: web-ui/src/stores/session.ts::startSession --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (REQ-TERM-043: matching Ready keeps Open available for surface %s) --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (confirms Stop immediately after Chat Ready without a batch refresh) --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (advances Chat Ready past an older revision for the same generation) -->
6. A transient lower-stage probe does not rewind the visible progress of the same Code or Vibe Start. Confirmed failure or termination still ends startup. <!-- @impl: web-ui/src/api/client.ts::startSession --> <!-- @test: web-ui/src/__tests__/api/client.test.ts (keeps %s Start progress from rolling back on a transient probe) -->
7. Code and Vibe show at most 95% until Open becomes available, when the bar fills and reads 100%. <!-- @impl: web-ui/src/components/InitProgress.tsx::progressPercent = 95 --> <!-- @test: web-ui/src/__tests__/components/InitProgress.test.tsx (reserves the full bar and 100% for Open in %s) -->

**Constraints:** None.

**Priority:** P1

**Dependencies:** None.

**Verification:** Automated: [Startup progress](../../web-ui/src/__tests__/components/InitProgress.test.tsx), [Chat startup lifecycle](../../web-ui/src/__tests__/stores/session.test.ts); Manual: [Choose the starting writer](../../documentation/lanes/terminal-and-ide.md#choose-the-starting-writer)

**Status:** Planned

---

### REQ-TERM-050: Workspace startup display

**Intent:** Show measured progress and relevant details without redundant readiness copy.

**Applies To:** User

**Acceptance Criteria:**

1. Vibe displays a dash when environment preparation was not timed. <!-- @impl: web-ui/src/components/InitProgress.tsx::InitProgressComponent --> <!-- @test: web-ui/src/__tests__/components/InitProgress.test.tsx (shows observed environment timing and omits the terminal detail in Vibe (skipped: %s)) -->
2. The Open button signals completion without a separate readiness subtitle. <!-- @impl: web-ui/src/components/InitProgress.tsx::InitProgressComponent --> <!-- @test: web-ui/src/__tests__/components/InitProgress.test.tsx (shows no elapsed placeholder if the workspace was already ready) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#choose-the-starting-writer -->
3. Vibe omits Terminal from startup Details. <!-- @impl: web-ui/src/components/InitProgress.tsx::InitProgressComponent --> <!-- @test: web-ui/src/__tests__/components/InitProgress.test.tsx (shows observed environment timing and omits the terminal detail in Vibe (skipped: %s)) -->
4. Startup Details shows **User** from the signed-in profile when available, capped at 26 characters including `...` when truncated. Other detail values are not truncated by this rule. <!-- @impl: web-ui/src/App.tsx::AppContent --> <!-- @impl: web-ui/src/components/InitProgress.tsx::InitProgressComponent --> <!-- @impl: web-ui/src/components/InitProgress.tsx::displayUserEmail --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (navigates to the new Vibe clone from the %s picker (%s)) --> <!-- @test: web-ui/src/__tests__/components/InitProgress.test.tsx (limits only the startup User email to 26 characters including the ellipsis) -->
5. Code and Vibe keep the surface-loading row visible as the fifth row from startup through Open. <!-- @impl: web-ui/src/components/InitProgress.tsx::InitProgressComponent --> <!-- @test: web-ui/src/__tests__/components/InitProgress.test.tsx (should apply pending class to pending steps) --> <!-- @test: web-ui/src/__tests__/components/InitProgress.test.tsx (keeps all five rows through a fast %s transition) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#choose-the-starting-writer -->
6. The surface-loading row in Code and Vibe exposes the applicable Pending, Loading, Completed, or Error description. <!-- @impl: web-ui/src/components/InitProgress.tsx::InitProgressComponent --> <!-- @test: web-ui/src/__tests__/components/InitProgress.test.tsx (should apply pending class to pending steps) --> <!-- @test: web-ui/src/__tests__/components/InitProgress.test.tsx (keeps all five rows through a fast %s transition) --> <!-- @test: web-ui/src/__tests__/components/InitProgress.test.tsx (counts elapsed Chat preparation without showing Ready or Open prematurely) --> <!-- @test: web-ui/src/__tests__/components/InitProgress.test.tsx (times Loading Terminal until the terminal attaches and freezes the elapsed time) --> <!-- @test: web-ui/src/__tests__/components/InitProgress.test.tsx (shows the startup error and describes %s as Error) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#choose-the-starting-writer -->
7. Loading Terminal’s one-decimal timer freezes in success green at Open. An already-attached terminal shows no duration. <!-- @impl: web-ui/src/components/InitProgress.tsx::InitProgressComponent --> <!-- @test: web-ui/src/__tests__/components/InitProgress.test.tsx (times Loading Terminal until the terminal attaches and freezes the elapsed time) --> <!-- @test: web-ui/src/__tests__/components/InitProgress.test.tsx (keeps all five rows through a fast %s transition) --> <!-- @test: web-ui/src/__tests__/components/InitProgress.test.tsx (shows no elapsed placeholder if the workspace was already ready) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#choose-the-starting-writer --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (REQ-TERM-043 AC7: preserves completed Code startup durations on remount and clears them for a fast new Start) -->

**Constraints:** Code and Vibe startup use the deployment font (default JetBrains Mono) at unchanged sizes and weights in a frameless Dashboard layout with the session name, reported percentage, single-color progress bar and separate bordered Startup progress and Details groups with right-aligned times and values. <!-- @impl: web-ui/src/styles/init-progress.css::.init-progress --> <!-- @impl: web-ui/src/components/InitProgress.tsx::InitProgressComponent --> <!-- @impl: web-ui/src/styles/init-progress.css::.init-progress-stages --> <!-- @test: web-ui/src/__tests__/components/InitProgress.test.tsx (shows the session, reported progress and separate startup and detail headings) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#choose-the-starting-writer -->

**Priority:** P1

**Dependencies:** [REQ-TERM-049](#req-term-049-shared-workspace-startup-progress)

**Verification:** Automated: [Layout](../../web-ui/src/__tests__/components/Layout.test.tsx), [InitProgress test](../../web-ui/src/__tests__/components/InitProgress.test.tsx); Manual: [Choose the starting writer](../../documentation/lanes/terminal-and-ide.md#choose-the-starting-writer)

**Status:** Implemented

---

### REQ-TERM-043: Visible terminal readiness gating

**Intent:** Explicit readiness acknowledgement controls when the selected terminal pane is displayed and focused.

**Applies To:** User

**Acceptance Criteria:**

1. Startup does not automatically focus the pane while readiness remains unacknowledged. <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (REQ-TERM-043 AC2-AC3: keeps one unfocused startup attachment through ready) -->
2. Ready for the current Start makes OPEN available; the single-pane Terminal waits for its browser attachment to connect as well. Managed Classic Pi Code startup uses the native readiness gate in [REQ-SESSION-015 AC7](session-lifecycle.md#req-session-015-container-port-readiness-gating-with-pre-warm-pre-condition). OPEN displays the already-mounted selected pane without replacing its attachment. <!-- @impl: web-ui/src/stores/session.ts::startSession --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (REQ-TERM-043: matching Ready keeps Open available for surface %s) --> <!-- @impl: web-ui/src/components/Terminal.tsx::Terminal --> <!-- @test: web-ui/src/__tests__/components/Terminal.test.tsx (REQ-TERM-043 AC4; REQ-TERM-044 AC2: OPEN reveals and focuses the already-mounted terminal) -->
3. OPEN leaves terminal panes belonging to other sessions unchanged. <!-- @impl: web-ui/src/components/Layout.tsx::handleOpenSessionById --> <!-- @impl: web-ui/src/components/Terminal.tsx::Terminal --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (REQ-TERM-043 AC6: OPEN dismisses readiness without directly manipulating transport) --> <!-- @test: web-ui/src/__tests__/components/Terminal.test.tsx (REQ-TERM-043 AC6: OPEN leaves foreign-session terminal instances unchanged) -->
4. After OPEN, the selected terminal pane receives focus. <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> <!-- @test: web-ui/src/__tests__/components/Terminal.test.tsx (REQ-TERM-043 AC4; REQ-TERM-044 AC2: OPEN reveals and focuses the already-mounted terminal) -->
5. Single-pane startup shows Connecting Terminal while the browser attaches. <!-- @impl: web-ui/src/components/InitProgress.tsx::InitProgressComponent --> <!-- @test: web-ui/src/__tests__/components/InitProgress.test.tsx (times Loading Terminal until the terminal attaches and freezes the elapsed time) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#choose-the-starting-writer -->
6. A Code start, whether selected explicitly or used by default, keeps its current-generation startup pane mounted while the first Pi surface status for that generation is pending. <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (keeps the Code startup pane mounted while the first surface status is pending (default: %s, action: %s, settings: %j)) --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (keeps Code startup visible while the Host has not identified a writer (Dashboard: %s)) -->
7. Observed completed step durations survive a startup view remount within the same Start and are reset for a new Start. <!-- @impl: web-ui/src/stores/session.ts::startSession --> <!-- @impl: web-ui/src/hooks/useStageTimings.ts::useStageTimings --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (REQ-TERM-043 AC7: preserves completed Code startup durations on remount and clears them for a fast new Start) -->

**Constraints:** OPEN does not transfer transport ownership from [REQ-TERM-046](#req-term-046-visible-terminal-startup-connection).

**Priority:** P0

**Dependencies:** [REQ-TERM-046](#req-term-046-visible-terminal-startup-connection)

**Verification:** Automated: [Startup status](../../web-ui/src/__tests__/components/InitProgress.test.tsx), [useTerminal.test.ts](../../web-ui/src/__tests__/hooks/useTerminal.test.ts), [Terminal.test.tsx](../../web-ui/src/__tests__/components/Terminal.test.tsx), [Layout.test.tsx](../../web-ui/src/__tests__/components/Layout.test.tsx), [session.test.ts](../../web-ui/src/__tests__/stores/session.test.ts); Manual: [Choose the starting writer](../../documentation/lanes/terminal-and-ide.md#choose-the-starting-writer)

**Status:** Implemented

---

### REQ-TERM-046: Visible terminal startup connection

**Intent:** Visible terminal panes initiate one early startup attachment lifecycle without selecting or replacing the prepared PTY.

**Applies To:** User

**Acceptance Criteria:**

1. A visible initializing pane does not initiate terminal attachment before startup reaches `mounting`. <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (REQ-TERM-043 AC1: does not connect before the terminal service reaches mounting) -->
2. At `mounting`, the visible pane starts one attachment lifecycle and does not start a second one merely because the UI stage changes to `ready`. <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (REQ-TERM-043 AC2-AC3: keeps one unfocused startup attachment through ready) -->
3. An already-running visible session connects immediately. <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (REQ-TERM-043 AC5: connects immediately when the session is already ready) -->
4. While initial managed Code is waiting for a native startup question, the attached terminal becomes visible to answer it without offering OPEN. After the question closes, normal readiness gating resumes. <!-- @impl: web-ui/src/components/Terminal.tsx::TerminalInstance --> <!-- @test: web-ui/src/__tests__/components/Terminal.test.tsx (REQ-TERM-043 AC8: exposes a native startup question without offering Open) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-code-startup-questions -->
5. Tiled Code keeps startup progress visible until the active session’s primary terminal can show the question; loss of that connection restores progress. <!-- @impl: web-ui/src/components/TerminalArea.tsx::showTiledStartupQuestion --> <!-- @test: web-ui/src/__tests__/components/TerminalArea.test.tsx (keeps tiled startup progress visible until the primary question is connected) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-code-startup-questions -->

**Constraints:**

- Before terminal-service admission, the Worker and Host refuse upgrades with retryable 1013 without assigning a PTY. <!-- @impl: src/routes/terminal.ts::handleWebSocketUpgrade --> <!-- @impl: host/src/terminal-ws.ts::attachTerminalConnectionHandler -->
- Startup attachment uses [authenticated session and terminal identity](#req-term-002-websocket-connection-to-container-pty) and [browser visible-pane ownership](#req-term-011-visible-terminal-panes-own-websocket-connections). `mounting` is neither server-side pane selection nor OPEN.
- [Classic clone offers](agents.md#req-agent-331-resume-a-shared-pi-transcript-after-clone) are not blocking startup questions; attachment and initial resize do not release them. <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (REQ-TERM-016: sends resize authority only for eligible browser activity (%s)) --> <!-- @impl: host/src/terminal-ws.ts::attachTerminalConnectionHandler --> <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> <!-- @test: host/__tests__/session-wire-protocol.test.js (REQ-TERM-028 AC5: Host attention WebSocket handles dispositions, not PTY traffic, and refuses stale attachments) -->
- The three-minute startup guard, bounded prewarm orphan window and MultiView visible-pane ownership remain unchanged.

**Priority:** P0

**Dependencies:** [REQ-SESSION-015](session-lifecycle.md#req-session-015-container-port-readiness-gating-with-pre-warm-pre-condition), [REQ-TERM-011](#req-term-011-visible-terminal-panes-own-websocket-connections)

**Verification:** Automated: [useTerminal.test.ts](../../web-ui/src/__tests__/hooks/useTerminal.test.ts), [Terminal question](../../web-ui/src/__tests__/components/Terminal.test.tsx), [Tiled question](../../web-ui/src/__tests__/components/TerminalArea.test.tsx); Manual: [Check Code startup questions](../../documentation/lanes/terminal-and-ide.md#check-code-startup-questions)

**Status:** Implemented

---

### REQ-TERM-044: Terminal restore and readiness rendering

**Intent:** Terminal surfaces preserve their current screen across genuine reattachments and complete readiness display transitions when layout is temporarily unavailable.

**Applies To:** User

**Acceptance Criteria:**

1. Reattaching an existing PTY restores its current serialized screen before normal output continues. <!-- @impl: host/src/session.ts::attach --> <!-- @test: host/__tests__/session-wire-protocol.test.js (attach() sends a restore frame as JSON carrying type="restore" once buffer has state) --> <!-- @test: host/__tests__/session-wire-protocol.test.js (REQ-TERM-044 AC1 / REQ-MOB-017 AC3: fullscreen mouse input survives attach) -->
2. OPEN completes and the terminal remains renderable when terminal layout dimensions are not yet available. <!-- @impl: web-ui/src/components/Terminal.tsx::Terminal --> <!-- @impl: web-ui/src/lib/xterm-internals.ts::resyncViewportScrollState --> <!-- @test: web-ui/src/__tests__/components/Terminal.test.tsx (REQ-TERM-043 AC4; REQ-TERM-044 AC2: OPEN reveals and focuses the already-mounted terminal) --> <!-- @test: web-ui/src/__tests__/lib/xterm-internals.test.ts (REQ-TERM-044 AC2: does not abort OPEN when viewport dimensions are not initialized yet) -->

**Constraints:** Rendering recovery must preserve the transport ownership defined by [REQ-TERM-046](#req-term-046-visible-terminal-startup-connection).

**Priority:** P0

**Dependencies:** [REQ-TERM-002](#req-term-002-websocket-connection-to-container-pty), [REQ-TERM-043](#req-term-043-visible-terminal-readiness-gating), [REQ-TERM-046](#req-term-046-visible-terminal-startup-connection)

**Verification:** Automated: [session-wire-protocol.test.js](../../host/__tests__/session-wire-protocol.test.js), [Terminal.test.tsx](../../web-ui/src/__tests__/components/Terminal.test.tsx), [xterm-internals.test.ts](../../web-ui/src/__tests__/lib/xterm-internals.test.ts)

**Status:** Implemented

---

### REQ-TERM-012: MultiView virtual session workspace

**Intent:** Users can open one virtual MultiView workspace that displays multiple existing sessions side by side without creating a backend session or changing the member sessions' lifecycle.

**Applies To:** User

**Acceptance Criteria:**

1. Exactly one virtual MultiView workspace can exist. Members may be Vibe, Code or both, initializing or mounted; stopped, errored and VS Code sessions are excluded. <!-- @impl: web-ui/src/stores/terminal-workspace.ts::liveTerminalSessionIds --> <!-- @test: web-ui/src/__tests__/stores/terminal-workspace.test.ts (REQ-TERM-012: MultiView retains Vibe and mixed members across surface changes) --> <!-- @impl: web-ui/src/stores/terminal-workspace.ts::MULTIVIEW_ID --> <!-- @test: web-ui/src/__tests__/stores/terminal-workspace.test.ts (terminalWorkspaceStore visible pane ownership) -->
2. Desktop MultiView accepts two to four member sessions; tablet MultiView accepts exactly two; mobile cannot launch MultiView. <!-- @impl: web-ui/src/stores/terminal-workspace.ts::getMultiViewCapacity --> <!-- @test: web-ui/src/__tests__/stores/terminal-workspace.test.ts (terminalWorkspaceStore visible pane ownership) -->
3. MultiView never appears as a normal Dashboard session card. <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-TERM-012: keeps MultiView virtual and opens it from the dashboard icon action) -->
4. Each member shows its own current surface: the confirmed Vibe attachment, Herdr terminal `1` or the selected Classic terminal. Opening the grid never switches writers. <!-- @impl: web-ui/src/styles/tiled-terminal-container.css::.tiled-terminal-slot --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyCodeFrame) --> <!-- @impl: web-ui/src/components/Layout.tsx::multiViewChats --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (REQ-TERM-012: MultiView preserves Chat across mixed panes and return to a single session) --> <!-- @impl: web-ui/src/components/TerminalArea.tsx::TerminalArea --> <!-- @test: web-ui/src/__tests__/components/TerminalArea.test.tsx (REQ-TERM-012: renders one connected terminal pane for each visible MultiView member) -->
5. Workspace switches preserve MultiView membership. <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @test: web-ui/src/__tests__/stores/terminal-workspace.test.ts (terminalWorkspaceStore visible pane ownership) -->
6. In either mode, when saved panes exist, Dashboard exposes an icon-only MultiView action beside the new-session button. <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-TERM-012: keeps MultiView virtual and opens it from the dashboard icon action) -->
7. Launch and reopen are available from either mode with the same device limits and saved membership. <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @impl: web-ui/src/components/SessionSwitcher.tsx::SessionSwitcher --> <!-- @test: web-ui/src/__tests__/components/SessionDropdown.test.tsx (REQ-TERM-012: reopens saved members from either session mode) --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-TERM-012: reopens saved MultiView from the Vibe Dashboard) --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (REQ-TERM-012: Code can open and close MultiView with Vibe saved for Dashboard) -->

**Constraints:**

- MultiView is frontend workspace state and must not be sent to backend session lifecycle, terminal route validation, storage, quota, or metrics APIs as a real session ID.
- MultiView membership is local browser state unless a future requirement adds cross-browser workspace sync.
- Workspace switches reconcile connections to visible panes under [REQ-TERM-011](#req-term-011-visible-terminal-panes-own-websocket-connections) AC3–AC4.

**Priority:** P1

**Dependencies:** [REQ-TERM-001](#req-term-001-terminal-surface-count-follows-session-mode), [REQ-TERM-002](#req-term-002-websocket-connection-to-container-pty), [REQ-TERM-011](#req-term-011-visible-terminal-panes-own-websocket-connections)

**Verification:** Automated: [Grid sizing](../../scripts/ci/smoke-pi-web-system-rows.mjs), [SessionDropdown.test.tsx](../../web-ui/src/__tests__/components/SessionDropdown.test.tsx), [Layout.test.tsx](../../web-ui/src/__tests__/components/Layout.test.tsx), [terminal-workspace.test.ts](../../web-ui/src/__tests__/stores/terminal-workspace.test.ts), [TerminalArea.test.tsx](../../web-ui/src/__tests__/components/TerminalArea.test.tsx), [TerminalGrid.test.tsx](../../web-ui/src/__tests__/components/TerminalGrid.test.tsx), [Dashboard.test.tsx](../../web-ui/src/__tests__/components/Dashboard.test.tsx), [FloatingTerminalButtons.test.tsx](../../web-ui/src/__tests__/components/FloatingTerminalButtons.test.tsx)

**Status:** Implemented

---

### REQ-TERM-052: Floating panel presentation

**Intent:** Keep controls readable while leaving the underlying workspace visible.

**Applies To:** User

**Acceptance Criteria:**

1. Codeflare dropdowns, popups and sheets, including Code’s agent picker and session switcher, use 90%-opaque backgrounds without blurring the backdrop or fading ordinary text, icons or controls. <!-- @impl: web-ui/src/styles/create-session-dialog.css::.create-session-dialog--agent --> <!-- @impl: web-ui/src/styles/session-dropdown.css::.session-dropdown--code --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyResponsiveDashboard) --> <!-- @impl: web-ui/src/styles/layout.css::.repository-restore-notice --> <!-- @impl: web-ui/src/styles/storage-panel.css::.storage-panel --> <!-- @impl: web-ui/src/styles/design-tokens.css::--color-floating-panel = rgba(31, 31, 34, 0.9) --> <!-- @impl: web-ui/src/styles/header.css::.operator-activity-panel --> <!-- @impl: web-ui/src/styles/session-context-menu.css::.session-context-menu --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (checkFloatingPanels) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#req-term-013-manual-qualification -->
2. As the keyboard or viewport changes, keep Code’s switcher within the unobscured active pane and Vibe popovers between the trigger and visible viewport bottom. Scrolling to the end reveals the entire final card and bottom border. <!-- @impl: web-ui/src/components/SessionDropdown.tsx::SessionDropdown --> <!-- @test: web-ui/src/__tests__/components/SessionDropdown.test.tsx (fits a long Vibe session list below the centered header as the viewport changes) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyResponsiveDashboard) --> <!-- @impl: web-ui/src/lib/overlay-position.ts::createOverlayPosition --> <!-- @test: web-ui/src/__tests__/components/SessionDropdown.test.tsx (keeps the open Code switcher at 90% opacity and above the keyboard across phone breakpoints) -->
3. Open Codeflare menus, popovers, dialogs and sheets shade the underlying interface with 50% black, matching Storage. The active panel stays undimmed. <!-- @impl: web-ui/src/styles/design-tokens.css::--color-overlay-backdrop = rgb(0 0 0 / 50%) --> <!-- @impl: web-ui/src/components/admin/AnalyticsFilters.css::.analytics-month-dialog --> <!-- @test: scripts/ci/smoke-pi-web-analytics.mjs (checkMonth) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (checkOverlayBackdrops) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#req-term-013-manual-qualification -->
4. Overlapping header menus, nested Session actions and Operator role help share one shade. Closing a layer restores the previous shade or removes it after the last panel closes. <!-- @impl: web-ui/src/styles/header.css::.header-actions --> <!-- @impl: web-ui/src/styles/operator-dropdown.css::.operator-activity-backdrop --> <!-- @impl: web-ui/src/styles/session-dropdown.css::.session-dropdown__backdrop --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (checkOverlayBackdrops) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#req-term-013-manual-qualification -->
5. Storage, Sessions and Tasks share the same blue-charcoal surface, 1px border, 12px side insets, accented heading, entrance slide and phone sheet handle. <!-- @impl: web-ui/src/styles/workspace-overlay.css::.storage-panel --> <!-- @impl: image/pi-web/codeflare-chrome/browser/footer.css::.codeflare-todo-header --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyResponsiveDashboard) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyStockTranscriptControls) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#vibe-todo-popup-acceptance -->

**Constraints:**

- Preserve focus, scrolling and dismissal. Keep desktop anchors. For Tasks placement see [REQ-AGENT-332](agents.md#req-agent-332-vibe-todo-popup).
- [REQ-AGENT-297](agents.md#req-agent-297-readable-chat-overlays) governs Chat’s own overlays.

**Priority:** P1

**Dependencies:** None.

**Verification:** Automated: [Switcher bounds](../../web-ui/src/__tests__/components/SessionDropdown.test.tsx), [Panel presentation](../../scripts/ci/smoke-pi-web-system-rows.mjs); Manual: [Desktop and phone panels](../../documentation/lanes/terminal-and-ide.md#req-term-013-manual-qualification)

**Status:** Implemented

---

### REQ-TERM-013: MultiView selection flow

**Intent:** Users can read and operate the in-session switcher over any workspace. They can create or reopen MultiView there on desktop and tablet, not on mobile.

**Applies To:** User

**Acceptance Criteria:**

1. Without a saved layout, the split-pane Start MultiView control previews the eligible pair’s names or the device’s selection range. It requires two eligible sessions and never appears on phones. <!-- @impl: web-ui/src/components/SessionDropdown.tsx::SessionDropdown --> <!-- @impl: web-ui/src/components/MultiViewActionRow.tsx::MultiViewActionRow --> <!-- @test: web-ui/src/__tests__/components/SessionDropdown.test.tsx (REQ-TERM-013: starts the only eligible pair immediately with the current pane first) --> <!-- @test: web-ui/src/__tests__/components/Dashboard.shutdown.test.tsx (REQ-TERM-013: Vibe and Code can share the two tablet slots) --> <!-- @test: web-ui/src/__tests__/components/SessionDropdown.test.tsx (REQ-TERM-013: keeps the dropdown open while toggling MultiView member sessions) --> <!-- @test: web-ui/src/__tests__/components/SessionDropdown.test.tsx (REQ-TERM-013: hides the MultiView action on mobile) -->
2. With exactly two eligible running or initializing sessions, start immediately with the current eligible session first. With more, keep the switcher open, preselect the current eligible session, and show a count against capacity as eligible cards toggle. <!-- @test: web-ui/src/__tests__/components/Dashboard.shutdown.test.tsx (REQ-TERM-013: Vibe and Code can share the two tablet slots) --> <!-- @impl: web-ui/src/components/SessionDropdown.tsx::SessionDropdown --> <!-- @test: web-ui/src/__tests__/components/SessionDropdown.test.tsx (SessionDropdown) --> <!-- @test: web-ui/src/__tests__/components/SessionDropdown.test.tsx (REQ-TERM-013: keeps the dropdown open while toggling MultiView member sessions) -->
3. Cancel and Escape exit selection without launching or navigating, even with a valid selection. Dismissing the switcher discards the draft. <!-- @impl: web-ui/src/components/SessionDropdown.tsx::SessionDropdown --> <!-- @test: web-ui/src/__tests__/components/SessionDropdown.test.tsx (REQ-TERM-013: rejects selection beyond desktop capacity without changing selected sessions) --> <!-- @test: web-ui/src/__tests__/components/SessionDropdown.test.tsx (REQ-TERM-013 AC3: exits selection below two members without launching or navigating) --> <!-- @test: web-ui/src/__tests__/components/SessionDropdown.test.tsx (REQ-TERM-013: Cancel and Escape discard a valid pair without launching or navigating) -->
4. A separate Open button launches only with at least two eligible selections within device capacity. A smaller capacity retains the first choices up to that limit. <!-- @impl: web-ui/src/components/SessionDropdown.tsx::SessionDropdown --> <!-- @test: web-ui/src/__tests__/components/SessionSwitcher.test.tsx (REQ-TERM-013: creates MultiView from selected session ids and delegates opening to Layout) --> <!-- @test: web-ui/src/__tests__/components/SessionDropdown.test.tsx (REQ-TERM-013: moving to tablet keeps the first two selected panes and limits Open) -->
5. Selecting beyond the viewport capacity is rejected without changing the existing selected set. <!-- @impl: web-ui/src/components/SessionDropdown.tsx::SessionDropdown --> <!-- @test: web-ui/src/__tests__/components/SessionDropdown.test.tsx (REQ-TERM-013: rejects selection beyond desktop capacity without changing selected sessions) -->
6. Selected session rows expose a pressed state and use the success visual variant. <!-- @impl: web-ui/src/components/SelectableSessionCard.tsx::SelectableSessionCard --> <!-- @impl: web-ui/src/styles/session-dropdown.css::.session-dropdown__selectable-card--selected --> <!-- @impl: web-ui/src/components/SessionStatCard.tsx::SessionStatCard --> <!-- @manual: documentation/lanes/terminal-and-ide.md#req-term-013-manual-qualification --> <!-- @test: web-ui/src/__tests__/components/Dashboard.shutdown.test.tsx (REQ-TERM-013: Vibe and Code can share the two tablet slots) -->
7. Over Chat, terminal and IDE, the in-session popover and mobile sheet use a single [REQ-TERM-052](#req-term-052-floating-panel-presentation) background behind both cards and gaps. <!-- @impl: web-ui/src/styles/session-dropdown.css::.session-dropdown --> <!-- @impl: web-ui/src/styles/session-dropdown.css::.session-dropdown--code --> <!-- @test: web-ui/src/__tests__/components/SessionDropdown.test.tsx (keeps the open Code switcher at 90% opacity and above the keyboard across phone breakpoints) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#req-term-013-manual-qualification -->

**Constraints:**

- Sessions that are stopped or in active shutdown are not selectable. <!-- @impl: web-ui/src/components/SessionDropdown.tsx::SessionDropdown --> <!-- @test: web-ui/src/__tests__/components/Dashboard.shutdown.test.tsx (REQ-TERM-013: an active %s session and a stopped card cannot take MultiView slots) -->
- A selected session entering shutdown releases its slot. <!-- @impl: web-ui/src/components/SessionDropdown.tsx::SessionDropdown --> <!-- @test: web-ui/src/__tests__/components/SessionDropdown.test.tsx (REQ-TERM-013: queued shutdown frees a selected slot and leaves Cancel available) -->
- The user can cancel selection if fewer than two eligible sessions remain. <!-- @impl: web-ui/src/components/SessionDropdown.tsx::SessionDropdown --> <!-- @test: web-ui/src/__tests__/components/SessionDropdown.test.tsx (REQ-TERM-013: queued shutdown frees a selected slot and leaves Cancel available) -->
- If the viewport can no longer support MultiView, exit selection without launching. <!-- @impl: web-ui/src/components/SessionDropdown.tsx::SessionDropdown --> <!-- @test: web-ui/src/__tests__/components/SessionDropdown.test.tsx (REQ-TERM-013: resizing to phone exits selection without launching) -->
- Resume for unmerged memory is unavailable while choosing MultiView panes. <!-- @impl: web-ui/src/components/SessionStatCard.tsx::SessionStatCard --> <!-- @test: web-ui/src/__tests__/components/Dashboard.shutdown.test.tsx (REQ-TERM-013: recovery Resume is disabled while selecting MultiView panes) -->
- While choosing panes, changing surface preserves session actions; VS Code rows retain actions but cannot be activated. <!-- @impl: web-ui/src/components/SessionDropdown.tsx::SessionDropdown --> <!-- @impl: web-ui/src/components/SelectableSessionCard.tsx::SelectableSessionCard --> <!-- @test: web-ui/src/__tests__/components/Dashboard.shutdown.test.tsx (REQ-TERM-013: MultiView preserves Vibe and VS Code actions without selecting the IDE) -->
- Capacity decisions must come from a shared viewport-capacity helper.
- The switcher scrolls independently. <!-- @manual: documentation/lanes/terminal-and-ide.md#req-term-013-manual-qualification -->
- Escape cancels Rename or the agent picker.
- Dismissing the action menu discards confirmation without switching sessions. <!-- @impl: web-ui/src/components/SessionDropdown.tsx::SessionDropdown --> <!-- @test: web-ui/src/__tests__/components/SessionDropdown.test.tsx (dismisses the nested confirmation before the switcher without changing sessions) -->
- Follow [REQ-AGENT-297](agents.md#req-agent-297-readable-chat-overlays) for readability without changing Chat’s own overlays.

**Priority:** P1

**Dependencies:** [REQ-TERM-012](#req-term-012-multiview-virtual-session-workspace)

**Verification:** Automated: [SessionDropdown.test.tsx](../../web-ui/src/__tests__/components/SessionDropdown.test.tsx), [SessionSwitcher.test.tsx](../../web-ui/src/__tests__/components/SessionSwitcher.test.tsx), [MultiView recovery card](../../web-ui/src/__tests__/components/Dashboard.shutdown.test.tsx); Manual: [REQ-TERM-013 procedure](../../documentation/lanes/terminal-and-ide.md#req-term-013-manual-qualification)

**Status:** Implemented

---

### REQ-TERM-051: Session switcher cards

**Intent:** Help users recognize their current workspace in the same list they see on the Dashboard.

**Applies To:** User

**Acceptance Criteria:**

1. Both switchers stack one column at every width. <!-- @impl: web-ui/src/components/SessionDropdown.tsx::SessionDropdown --> <!-- @impl: web-ui/src/styles/session-dropdown.css::.session-dropdown--popover --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyDashboardLayout) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#req-term-013-manual-qualification -->
2. Both modes match Dashboard order: running sessions by earliest start, followed by all other sessions by most recent activity. <!-- @impl: web-ui/src/lib/session-presentation.ts::orderedSessionCards --> <!-- @test: web-ui/src/__tests__/components/SessionDropdown.test.tsx (REQ-SESSION-243: uses start order for live work and recent activity for the rest) -->
3. The current workspace outline stays complete below dividers, follows the exposed corners of the list and stays square at shared edges. A single card has four rounded corners. <!-- @impl: web-ui/src/styles/session-dropdown.css::.session-dropdown__selectable-card:first-child --> <!-- @impl: web-ui/src/styles/session-dropdown.css::.session-dropdown__selectable-card:last-child --> <!-- @impl: web-ui/src/components/SessionStatCard.tsx::SessionStatCard --> <!-- @impl: web-ui/src/styles/session-stat-card.css::.session-stat-card--active::after --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (checkCurrentOutline) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#req-term-013-manual-qualification -->
4. Uppercase the closed switcher’s running session label visually. Preserve original names in the menu, MultiView and storage, and the phone icon-only trigger. <!-- @impl: web-ui/src/components/SessionSwitcher.tsx::SessionSwitcher --> <!-- @impl: web-ui/src/styles/session-switcher.css::.session-switcher__name--uppercase --> <!-- @test: web-ui/src/__tests__/components/SessionSwitcher.test.tsx (uppercases only the closed running session label on %s) --> <!-- @test: web-ui/src/__tests__/components/SessionSwitcher.test.tsx (preserves MultiView label case with a running session focused) --> <!-- @test: web-ui/src/__tests__/components/SessionSwitcher.test.tsx (shows layers icon instead of session name on mobile) -->

5. In Vibe’s popover and phone sheet, the dashed New Session control uses the white session label color for the plus and text and the same 0.875rem label size. Code keeps its contrasting filled picker toggle. <!-- @impl: web-ui/src/styles/session-dropdown.css::.session-dropdown__new-session = color: #e8e8e8 --> <!-- @impl: web-ui/src/styles/session-dropdown.css::.session-dropdown__new-session = font: var(--text-base)/1.125rem var(--font-mono) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyDashboardLayout) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#req-term-013-manual-qualification -->
6. Match Dashboard card widths within pane bounds, responsive metrics, running accents and 3 px dark separators between accented cards. <!-- @impl: web-ui/src/styles/session-dropdown.css::.session-dropdown--popover --> <!-- @impl: web-ui/src/styles/session-stat-card.css::.stat-card.session-stat-card --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (checkSessionCard) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (checkDivider) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyDashboardLayout) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#req-term-013-manual-qualification -->
7. Show up to three complete cards and 42 px of the fourth when space permits. <!-- @impl: web-ui/src/lib/session-presentation.ts::fitRecentSessions --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyDashboardLayout) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#req-term-013-manual-qualification -->

**Constraints:** None.

**Priority:** P1

**Dependencies:** [REQ-GITHUB-334](github.md#req-github-334-recent-sessions-in-the-vibe-summary), [REQ-SESSION-248](session-lifecycle.md#req-session-248-session-card-summaries)

**Verification:** Automated: [Switcher label](../../web-ui/src/__tests__/components/SessionSwitcher.test.tsx), [Switcher order](../../web-ui/src/__tests__/components/SessionDropdown.test.tsx), [card layout](../../scripts/ci/smoke-pi-web-system-rows.mjs); Manual: [Switcher presentation](../../documentation/lanes/terminal-and-ide.md#req-term-013-manual-qualification)

**Status:** Implemented

---

### REQ-TERM-053: Inline Code session launch

**Intent:** Start a session from the Code switcher without opening a second dialog.

**Applies To:** User

**Acceptance Criteria:**

1. In Code, New Session toggles the allowed choices inline above the cards. <!-- @impl: web-ui/src/components/SessionDropdown.tsx::SessionDropdown --> <!-- @test: web-ui/src/__tests__/components/SessionDropdown.test.tsx (toggles allowed Code agents inline without another dialog (mobile: %s)) -->
2. Escape collapses the choices and returns focus to New Session without closing the switcher. <!-- @impl: web-ui/src/components/SessionDropdown.tsx::SessionDropdown --> <!-- @test: web-ui/src/__tests__/components/SessionDropdown.test.tsx (collapses the inline picker on Escape and returns focus to New Session without closing the switcher) -->
3. Selecting an agent launches once and closes the switcher. <!-- @impl: web-ui/src/components/SessionDropdown.tsx::SessionDropdown --> <!-- @test: web-ui/src/__tests__/components/SessionDropdown.test.tsx (launches the chosen inline agent in one click and closes the switcher) -->

**Constraints:** Vibe keeps its direct launch flow.

**Priority:** P1

**Dependencies:** [REQ-AGENT-002](agents.md#req-agent-002-agent-selection-at-session-creation)

**Verification:** Automated: [Inline choices, dismissal and launch](../../web-ui/src/__tests__/components/SessionDropdown.test.tsx)

**Status:** Implemented

---

<a id="req-term-014-stable-scrollback-under-sustained-output"></a>
### REQ-TERM-014: Terminal scroll anchoring under scrollback trimming

**Intent:** Long-running terminal output must keep bottom-following users at the live prompt while preserving a manually selected scrollback viewport until the user returns to bottom.

**Applies To:** User

**Acceptance Criteria:**

1. A terminal following the bottom remains at the bottom while output exceeds the scrollback cap. <!-- @impl: web-ui/src/hooks/useScrollCorrection.ts::useScrollCorrection --> <!-- @test: web-ui/src/__tests__/hooks/useScrollCorrection.test.ts (REQ-TERM-014: re-anchors a bottom-following terminal when scrollback trimming displaces it) -->
2. Any registered user-scroll intent establishes manual viewport ownership until the viewport returns to the live bottom, regardless of continuing output. <!-- @impl: web-ui/src/hooks/useScrollCorrection.ts::useScrollCorrection --> <!-- @test: web-ui/src/__tests__/hooks/useScrollCorrection.test.ts (useScrollCorrection / REQ-TERM-014 terminal scroll anchoring) -->
3. Manual normal-buffer ownership defers streamed output; returning to bottom releases it progressively, and renewed upward scrolling defers the remainder. <!-- @impl: web-ui/src/stores/terminal-output.ts::flushWriteBuffer --> <!-- @test: web-ui/src/__tests__/stores/terminal.test.ts (REQ-TERM-014 AC3: defers streamed output while the user owns the viewport and flushes on bottom return) --> <!-- @test: web-ui/src/__tests__/stores/terminal.test.ts (REQ-TERM-014 AC3: releases the hold in bounded slices and re-defers when the reader scrolls up mid-release) --> <!-- @test: web-ui/src/__tests__/stores/terminal.test.ts (REQ-TERM-014 AC5: a cap-exceeding hold drops oldest chunks and never writes through a reader) -->
4. Returning a manually owned viewport to the live bottom releases that ownership and restores bottom following for later output. <!-- @impl: web-ui/src/hooks/useScrollCorrection.ts::useScrollCorrection --> <!-- @test: web-ui/src/__tests__/hooks/useScrollCorrection.test.ts (REQ-TERM-014 AC1/AC2: returning to bottom releases manual ownership and restores bottom following) -->
5. Output held past the cap discards oldest whole atomic units, including any individually over-cap unit. <!-- @impl: web-ui/src/stores/terminal-output.ts::flushWriteBuffer --> <!-- @test: web-ui/src/__tests__/stores/terminal.test.ts (REQ-TERM-014 AC5: a cap-exceeding hold drops oldest chunks and never writes through a reader) -->
6. User input of any route while reading normal-buffer scrollback re-anchors the viewport to the live bottom; alternate-buffer applications are unaffected. <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (REQ-TERM-014 AC6: user input while reading scrollback re-anchors the viewport to the live bottom) -->
7. Mouse-wheel scrollback navigation in the normal buffer moves the viewport by exactly the wheel delta; alternate-buffer and zoom-modified wheel events pass through to the application untouched. <!-- @impl: web-ui/src/lib/terminal-wheel.ts::attachWheelScrolling --> <!-- @test: web-ui/src/__tests__/lib/terminal-wheel.test.ts (terminal-wheel / REQ-TERM-014 AC7 buffer-authoritative wheel scrolling) -->

**Constraints:**

- The write buffer defers, drops oldest held data, or writes; it never scrolls the viewport.
- Output-driven trimming stays delegated to xterm.
- Navigation and anchoring scroll the buffer service with paired repaint; `scrollOnUserInput` stays disabled; refits retaining reader position re-command DOM scroll state ([AD105](../../documentation/decisions/README.md#ad105-streamed-output-defers-while-the-user-reads-scrollback-keyboard-open-swipes-are-always-terminal-input), [AD110](../../documentation/decisions/README.md#ad110-terminal-scrolling-is-buffer-authoritative-on-every-route-held-output-ring-drops)).
- Held output caps at 2,000,000 characters (oldest whole chunks dropped past it); bottom-return release targets 65,536 characters per tick. The last whole atomic unit may exceed that target; ownership is rechecked between ticks.
- Alternate-buffer output never defers — fullscreen applications own their history and have no scrollback to read.
- A zero display offset during full-buffer trimming is valid xterm behavior, not evidence of a browser reset.
- The short intent window correlates input (touch, pointer drags, floating-button navigation) with its first scroll event and never expires persistent manual ownership.
- Mobile keyboard resizing preserves the existing virtual-keyboard safeguards.

**Priority:** P1

**Dependencies:** [REQ-TERM-002](#req-term-002-websocket-connection-to-container-pty), [REQ-TERM-008](#req-term-008-write-batching-at-30fps), [REQ-TERM-011](#req-term-011-visible-terminal-panes-own-websocket-connections)

**Verification:** Automated: [useScrollCorrection.test.ts](../../web-ui/src/__tests__/hooks/useScrollCorrection.test.ts), [Layout.test.tsx](../../web-ui/src/__tests__/components/Layout.test.tsx), [terminal.test.ts](../../web-ui/src/__tests__/stores/terminal.test.ts), [useTerminal.test.ts](../../web-ui/src/__tests__/hooks/useTerminal.test.ts), [terminal-wheel.test.ts](../../web-ui/src/__tests__/lib/terminal-wheel.test.ts)

**Status:** Implemented

---

### REQ-TERM-021: Synchronized-output frame atomicity

**Intent:** Full-screen agent redraws authored as DEC 2026 synchronized frames (Pi's clear-and-replay frames foremost) reach xterm as the atomic units the application wrote, so a slow multi-message arrival can never trip xterm's synchronized-output safety timeout and paint a partially rebuilt transcript — the "viewport walks through the entire scrollback and snaps back" flash.

**Applies To:** User

**Acceptance Criteria:**

1. A synchronized-output frame arriving split across terminal WebSocket messages reaches xterm in exactly one write call, byte-identical and in stream order, including markers split across message boundaries; a redundant begin marker does not extend the frame. <!-- @impl: web-ui/src/lib/terminal-frames.ts::createFrameAssembler --> <!-- @impl: web-ui/src/stores/terminal-output.ts::scheduleWrite --> <!-- @test: web-ui/src/__tests__/lib/terminal-frames.test.ts (REQ-TERM-021 AC1: a frame split across chunks emits nothing until the end marker, then exactly one byte-identical unit) --> <!-- @test: web-ui/src/__tests__/stores/terminal.test.ts (REQ-TERM-021 AC1: a synchronized frame split across WebSocket messages reaches xterm as exactly one write) -->
2. Output containing no synchronized-output markers keeps the existing bounded write batching unchanged. <!-- @impl: web-ui/src/lib/terminal-frames.ts::createFrameAssembler --> <!-- @test: web-ui/src/__tests__/lib/terminal-frames.test.ts (REQ-TERM-021 AC2: ordinary output passes through unchanged, in order) -->
3. An unterminated or oversize frame fails open within the configured stall timeout and size ceiling instead of deferring output indefinitely. <!-- @impl: web-ui/src/lib/terminal-frames.ts::createFrameAssembler --> <!-- @impl: web-ui/src/stores/terminal-output.ts::flushWriteBuffer --> <!-- @test: web-ui/src/__tests__/lib/terminal-frames.test.ts (REQ-TERM-021 AC3: a stalled frame fails open after the stall timeout, not before) --> <!-- @test: web-ui/src/__tests__/lib/terminal-frames.test.ts (REQ-TERM-021 AC3: a frame exceeding the size ceiling fails open immediately) --> <!-- @test: web-ui/src/__tests__/stores/terminal.test.ts (REQ-TERM-021 AC3: a stalled partial frame fails open through the flush tick after the stall timeout) -->
4. The read-hold, held-output cap, and bounded release operate on whole atomic units: a synchronized frame held for a reading user releases in one write and is never split by the release budget. <!-- @impl: web-ui/src/stores/terminal-output.ts::flushWriteBuffer --> <!-- @test: web-ui/src/__tests__/stores/terminal.test.ts (REQ-TERM-021 AC4: a held synchronized frame releases whole through the read-hold, never split) -->
5. Re-anchoring to the live bottom when the buffer already reports bottom restores output-follow and re-commands the viewport scroll state without repainting. <!-- @impl: web-ui/src/lib/xterm-internals.ts::scrollBufferToBottom --> <!-- @test: web-ui/src/__tests__/lib/xterm-internals.test.ts (REQ-TERM-021 AC5: repairs stale scroll state at the nominal bottom instead of no-opping) -->
6. A partially assembled frame never survives a WebSocket stream boundary. <!-- @impl: web-ui/src/stores/terminal.ts::handleWebSocketClose --> <!-- @test: web-ui/src/__tests__/stores/terminal.test.ts (REQ-TERM-021 AC6: a partially assembled frame does not survive a WebSocket stream boundary) --> <!-- @test: web-ui/src/__tests__/stores/terminal.test.ts (REQ-TERM-021 AC6: a final close paints already-complete units once and drops the partial frame) -->
7. Queued complete units are superseded by the host's authoritative restore on reconnectable closes and painted once on final closes. <!-- @impl: web-ui/src/stores/terminal.ts::handleWebSocketClose --> <!-- @test: web-ui/src/__tests__/stores/terminal.test.ts (REQ-SESSION-012 AC7 / REQ-TERM-003: delivered 1011 backs off, restores the same terminal and accepts fresh input/output) --> <!-- @test: web-ui/src/__tests__/stores/terminal.test.ts (REQ-TERM-021 AC6: a final close paints already-complete units once and drops the partial frame) -->

**Constraints:**

- Frame markers are `ESC[?2026h`/`ESC[?2026l`, tracked as a set/reset mode (the first end marker closes the frame, matching the emulator); assembly is buffer-type-agnostic and byte-transparent for applications that never emit them.
- Atomicity relies on xterm parsing one write call synchronously — no asynchronous parser handlers may be registered on the terminal.
- Fail-open bounds are fixed constants (stall timeout, per-frame size ceiling); failing open restores pre-assembly behavior, never data loss beyond the existing held-output cap ([AD111](../../documentation/decisions/README.md#ad111-synchronized-output-frames-are-delivered-atomically-at-the-write-boundary)).
- The zero-delta bottom anchor clears a stale user-scroll lock through the buffer service without firing a scroll event or repaint.

**Priority:** P1

**Dependencies:** [REQ-TERM-008](#req-term-008-write-batching-at-30fps), [REQ-TERM-014](#req-term-014-terminal-scroll-anchoring-under-scrollback-trimming)

**Verification:** Automated: [terminal-frames.test.ts](../../web-ui/src/__tests__/lib/terminal-frames.test.ts), [terminal.test.ts](../../web-ui/src/__tests__/stores/terminal.test.ts), [xterm-internals.test.ts](../../web-ui/src/__tests__/lib/xterm-internals.test.ts)

**Status:** Implemented

---

### REQ-TERM-022: An unreachable container ends the upgrade instead of escaping it

**Intent:** A terminal upgrade the container cannot answer must end as a close the client understands, because an escaping error reaches the browser as an abnormal closure on a socket that never opened, and a reconnect that never opens a socket never advances its backoff — so the tab retries at its base delay for as long as the session is unreachable.

**Applies To:** User

**Acceptance Criteria:**

1. A forward the container rejects ends the upgrade with a retryable close rather than propagating the error, so the client's reconnect backoff governs the retry rate. <!-- @impl: src/routes/terminal.ts::handleWebSocketUpgrade --> <!-- @test: src/__tests__/routes/terminal-ws.test.ts (resolves with a WebSocket close instead of propagating the container reject) -->

**Constraints:** Rejected and unanswered forwards remain retryable; only recorded session status can declare the session over.

**Priority:** P0

**Dependencies:** [REQ-SESSION-018](session-lifecycle.md#req-session-018-d1-lifecycle-evidence-is-generation-fenced)

**Verification:** Automated: [terminal-ws.test.ts](../../src/__tests__/routes/terminal-ws.test.ts)

**Status:** Implemented

---

### REQ-TERM-015: Focused Pane Owns URL Detection

**Intent:** Browser URL detection belongs to the eligible focused terminal pane so stale panes cannot clear the active pane's detected URL.

**Applies To:** User

**Acceptance Criteria:**

1. URL detection records the owning session and terminal ID of the focused, initialized, connection-eligible pane, even while its browser tab is hidden; returning neither restarts detection nor clears the link solely because visibility changed. <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> <!-- @impl: web-ui/src/stores/terminal-url-detection.ts::startUrlDetection --> <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (REQ-TERM-016: sends resize authority only for eligible browser activity (%s)) -->
2. Cleanup stops URL detection only for the same owning session and terminal id. <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> <!-- @impl: web-ui/src/stores/terminal-url-detection.ts::stopUrlDetection --> <!-- @test: web-ui/src/__tests__/stores/terminal-url-detection.test.ts (REQ-TERM-015: keeps the focused pane scanner when an older pane cleans up) -->

**Constraints:**

- Unscoped cleanup is reserved for explicit global resets, not terminal component unmounts.

**Priority:** P0

**Dependencies:** [REQ-TERM-011](#req-term-011-visible-terminal-panes-own-websocket-connections)

**Verification:** Automated: [useTerminal.test.ts](../../web-ui/src/__tests__/hooks/useTerminal.test.ts), [terminal-url-detection.test.ts](../../web-ui/src/__tests__/stores/terminal-url-detection.test.ts)

**Status:** Implemented

---

### REQ-TERM-054: Classic Pi theme

**Intent:** Distinguish submitted messages and tool results without hiding the workspace gradient.

**Applies To:** User

**Acceptance Criteria:**

1. Classic Pi defaults to Codeflare when no theme is set. Restarts preserve saved choices, including automatic light/dark pairs. <!-- @impl: entrypoint.sh::configure_pi_packages_and_review_inventory --> <!-- @test: host/__tests__/pi-classic-theme.test.js (REQ-TERM-054: Classic defaults to Codeflare without resetting a saved Pi selection) -->
2. Reconnecting restores the active theme. <!-- @impl: host/src/session.ts::attach --> <!-- @test: host/__tests__/session-wire-protocol.test.js (REQ-TERM-054: restore the latest Classic theme choice on attachment) -->
3. In Codeflare, submitted user prompts use the active accent as a 30% transparent background. <!-- @impl: web-ui/src/lib/terminal-theme.ts::attachClassicTheme --> <!-- @impl: preseed/agents/pi/extensions/startup-header.ts::reportClassicTheme --> <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> <!-- @impl: image/pi-classic-theme.mjs::classicTheme --> <!-- @impl: web-ui/src/styles/terminal.css::.terminal-container--pi --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyClassicTheme) --> <!-- @test: host/__tests__/pi-classic-theme.test.js (REQ-TERM-054: Pi loads four distinct Classic fills and keeps the remaining system colors) -->
4. In Codeflare, pending, successful and failed tool backgrounds retain their neutral, green and red hues at 30% transparency. <!-- @impl: web-ui/src/lib/terminal-theme.ts::attachClassicTheme --> <!-- @impl: preseed/agents/pi/extensions/startup-header.ts::reportClassicTheme --> <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> <!-- @impl: image/pi-classic-theme.mjs::classicTheme --> <!-- @impl: web-ui/src/styles/terminal.css::.terminal-container--pi --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyClassicTheme) -->
5. Other Pi colors stay unchanged. <!-- @impl: image/pi-classic-theme.mjs::classicTheme --> <!-- @test: host/__tests__/pi-classic-theme.test.js (REQ-TERM-054: Pi loads four distinct Classic fills and keeps the remaining system colors) -->
6. In Open TUI and Pi’s built-in fallback, switching to or from Codeflare immediately applies the selected theme’s backgrounds without restarting Pi. <!-- @impl: preseed/agents/pi/extensions/startup-header.ts::reportClassicTheme --> <!-- @impl: web-ui/src/lib/terminal-theme.ts::attachClassicTheme --> <!-- @test: host/__tests__/pi-classic-theme.test.js (REQ-TERM-054: Pi loads four distinct Classic fills and keeps the remaining system colors) -->

**Constraints:** Only the primary Classic Pi pane applies the tints, leaving Vibe unchanged.

**Priority:** P1

**Dependencies:** [REQ-TERM-016](#req-term-016-terminal-pane-reconnect-and-resize-authority)

**Verification:** Automated: [Pi settings and colors](../../host/__tests__/pi-classic-theme.test.js), [Session restore](../../host/__tests__/session-wire-protocol.test.js), [Chromium rendering](../../scripts/ci/smoke-pi-web-system-rows.mjs).

**Status:** Implemented

---

### REQ-TERM-055: Guided Tours

**Intent:** Learn a feature on its real controls without running actions or losing progress when switching workspaces.

**Applies To:** User

**Acceptance Criteria:**

1. Automatic tours start on first use and resume unfinished steps, skipping unavailable controls. <!-- @impl: web-ui/src/components/tours/GuidedTourHost.tsx::GuidedTourHost --> <!-- @impl: web-ui/src/lib/guided-tours/controller.ts::createGuidedTours --> <!-- @test: web-ui/src/__tests__/components/GuidedTours.test.tsx (guides a first visit through available controls without triggering the real action) --> <!-- @test: web-ui/src/__tests__/components/GuidedTours.test.tsx (resumes a saved step, pauses for a blocking surface and advances on the actual control) --> <!-- @impl: web-ui/src/lib/guided-tours/targets.ts::visibleSteps -->
2. A tour pauses behind blocking dialogs and yields to typing, including input before progress arrives. <!-- @impl: web-ui/src/components/tours/GuidedTourHost.tsx::GuidedTourHost --> <!-- @test: web-ui/src/__tests__/components/GuidedTours.test.tsx (resumes a saved step, pauses for a blocking surface and advances on the actual control) --> <!-- @test: web-ui/src/__tests__/components/GuidedTours.test.tsx (does not start over typing or on a failed read; retries and isolates account changes) --> <!-- @test: web-ui/src/__tests__/components/GuidedTours.test.tsx (waits for the next visit if typing begins before progress arrives) -->
3. Back and Next navigate without activating controls; using the highlighted control can advance the step. <!-- @impl: web-ui/src/components/tours/GuidedTourHost.tsx::GuidedTourHost --> <!-- @test: web-ui/src/__tests__/components/GuidedTours.test.tsx (guides a first visit through available controls without triggering the real action) --> <!-- @test: web-ui/src/__tests__/components/GuidedTours.test.tsx (resumes a saved step, pauses for a blocking surface and advances on the actual control) -->
4. Finish records completion; Close or Escape records dismissal. <!-- @impl: web-ui/src/components/tours/GuidedTourHost.tsx::GuidedTourHost --> <!-- @impl: web-ui/src/lib/guided-tours/controller.ts::createGuidedTours --> <!-- @test: web-ui/src/__tests__/components/GuidedTours.test.tsx (guides a first visit through available controls without triggering the real action) --> <!-- @test: web-ui/src/__tests__/components/GuidedTours.test.tsx (remembers dismissal across visits and permits manual replay with automatic tours off) --> <!-- @impl: web-ui/src/components/tours/TourSpotlight.tsx::SpotlightLayer --> <!-- @test: web-ui/src/__tests__/components/TourSpotlight.test.tsx (offers keyboard entry without trapping focus and consumes only dismissal on the target) -->
5. A named nonmodal step announces progress without trapping focus or interrupting composition. <!-- @impl: web-ui/src/components/tours/TourSpotlight.tsx::SpotlightLayer --> <!-- @test: web-ui/src/__tests__/components/TourSpotlight.test.tsx (portals a named, described nonmodal step and delegates each action to the parent) --> <!-- @test: web-ui/src/__tests__/components/TourSpotlight.test.tsx (offers keyboard entry without trapping focus and consumes only dismissal on the target) --> <!-- @test: web-ui/src/__tests__/components/TourSpotlight.test.tsx (leaves typing and composition alone and restores focus only when leaving the card) -->

**Notes:** First-visit and replay guidance is documented at [Guided tour entry checks](../../documentation/lanes/terminal-and-ide.md#guided-tour-entry-checks).

**Constraints:** None.

**Priority:** P1

**Dependencies:** [REQ-TERM-058](#req-term-058-account-tour-progress)

**Verification:** Automated: [Lifecycle](../../web-ui/src/__tests__/components/GuidedTours.test.tsx), [Spotlight](../../web-ui/src/__tests__/components/TourSpotlight.test.tsx)

**Status:** Implemented

---

### REQ-TERM-060: Guided tour spotlight

**Intent:** Distinguish instructions from their moving target across screen sizes and themes.

**Applies To:** User

**Acceptance Criteria:**

1. The spotlight keeps its border inside the viewport while exposing only the visible portion of the moving target, including across embedded frames. <!-- @test: web-ui/src/__tests__/components/TourSpotlight.test.tsx (keeps the full highlight inside viewport edges without expanding the clickable area) --> <!-- @impl: web-ui/src/components/tours/TourSpotlight.tsx::SpotlightLayer --> <!-- @test: web-ui/src/__tests__/components/TourSpotlight.test.tsx (tracks movement without widening the hole and closes it on detach) --> <!-- @test: web-ui/src/__tests__/components/TourSpotlight.test.tsx (projects a shadow control through nested frames, clips to frame bounds and handles local Escape) --> <!-- @test: web-ui/src/__tests__/components/TourSpotlight.test.tsx (reveals an offscreen control without repeatedly pulling the user back) -->
2. Keep the card within the keyboard viewport, extending its connector into spare space without shrinking the card. <!-- @impl: web-ui/src/components/tours/TourSpotlight.tsx::place --> <!-- @manual: documentation/lanes/terminal-and-ide.md#guided-tour-entry-checks --> <!-- @impl: web-ui/src/components/tours/TourSpotlight.tsx::SpotlightLayer --> <!-- @test: web-ui/src/__tests__/components/TourSpotlight.test.tsx (attaches the card to the target in portrait, keyboard and landscape viewports) -->
3. Draw the connector once per step, immediately under reduced motion. <!-- @impl: web-ui/src/components/tours/TourSpotlight.tsx::SpotlightLayer --> <!-- @test: web-ui/src/__tests__/components/TourSpotlight.test.tsx (draws once per step and keeps the same timeline while the target moves) --> <!-- @test: web-ui/src/__tests__/components/TourSpotlight.test.tsx (shows a static connector immediately on every step with reduced motion) -->
4. Let users move the card aside for oversized targets. <!-- @impl: web-ui/src/components/tours/TourSpotlight.tsx::SpotlightLayer --> <!-- @impl: web-ui/src/components/tours/TourSpotlight.tsx::place --> <!-- @test: web-ui/src/__tests__/components/TourSpotlight.test.tsx (keeps oversized targets usable by moving the scrollable card to the other edge) -->
5. The opaque, dark Guided tour card uses the active accent for its border and connector to the outlined target, retaining accessible navigation. <!-- @impl: web-ui/src/components/tours/TourSpotlight.tsx::SpotlightLayer --> <!-- @test: web-ui/src/__tests__/components/TourSpotlight.test.tsx (portals a named, described nonmodal step and delegates each action to the parent) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#guided-tour-entry-checks -->
6. The compass progress ring and announced step follow the current step and available total across tours. <!-- @impl: web-ui/src/components/tours/TourSpotlight.tsx::SpotlightLayer --> <!-- @test: web-ui/src/__tests__/components/TourSpotlight.test.tsx (reports compass progress as the step and available total change) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#guided-tour-entry-checks -->
7. Tour typography follows the effective interface font and scale, including the defaults. <!-- @impl: web-ui/src/components/tours/TourSpotlight.tsx::SpotlightLayer --> <!-- @manual: documentation/lanes/terminal-and-ide.md#guided-tour-entry-checks -->

**Constraints:** None.

**Priority:** P1

**Dependencies:** [REQ-TERM-055](#req-term-055-guided-tours)

**Verification:** Automated: [TourSpotlight](../../web-ui/src/__tests__/components/TourSpotlight.test.tsx); Manual: [Guided tour entry checks](../../documentation/lanes/terminal-and-ide.md#guided-tour-entry-checks)

**Status:** Implemented

---

### REQ-TERM-056: Guided tour entry

**Intent:** Show guidance when a feature becomes usable, not merely when its launcher is visible.

**Applies To:** User

**Acceptance Criteria:**

1. Show only tours and steps supported by the current capabilities and available controls. <!-- @impl: web-ui/src/lib/guided-tours/targets.ts::visibleSteps --> <!-- @impl: web-ui/src/lib/guided-tours/catalogue.ts::catalogue --> <!-- @test: web-ui/src/__tests__/components/GuidedTours.test.tsx (restricts provider guidance to demo agent prompts and removes unavailable features) --> <!-- @test: web-ui/src/__tests__/components/TourTargets.test.ts (shows GitHub and VS Code steps only for available actions) -->
2. Only a public demo Pi prompt in Vibe or Code offers `/login` instructions for a subscription or API key; Enterprise and non-Pi prompts omit them. <!-- @impl: web-ui/src/lib/guided-tours/catalogue.ts::login --> <!-- @impl: web-ui/src/lib/guided-tours/targets.ts::visibleSteps --> <!-- @test: web-ui/src/__tests__/components/GuidedTours.test.tsx (restricts provider guidance to demo agent prompts and removes unavailable features) --> <!-- @test: web-ui/src/__tests__/components/Terminal.test.tsx (offers provider sign-in only on a connected primary agent terminal in demo mode) --> <!-- @test: web-ui/src/__tests__/components/TourTargets.test.ts (targets only the active Vibe prompt and the opened Tasks panel, never a parked editor or a question) -->
3. Dashboard, Vibe Mode and Code Mode start their matching tour on entry to the ready screen. <!-- @impl: web-ui/src/components/Layout.tsx::tourSurface --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (guides the dashboard using the actual launch and settings controls) --> <!-- @test: web-ui/src/__tests__/components/Terminal.test.tsx (offers provider sign-in only on a connected primary agent terminal in demo mode) --> <!-- @test: web-ui/src/__tests__/components/TourTargets.test.ts (targets only the active Vibe prompt and the opened Tasks panel, never a parked editor or a question) --> <!-- @manual -->
4. Opening Session Switcher, Settings normally, Vibe Tasks & Graphs or in-session Storage starts the corresponding panel tour. <!-- @impl: web-ui/src/components/Layout.tsx::tourSurface --> <!-- @impl: web-ui/src/lib/guided-tours/targets.ts::resolveTour --> <!-- @test: web-ui/src/__tests__/components/TourTargets.test.ts (targets only the active Vibe prompt and the opened Tasks panel, never a parked editor or a question) --> <!-- @test: web-ui/src/__tests__/components/TourTargets.test.ts (prioritizes the open session switcher and pauses behind real dialogs) --> <!-- @test: web-ui/src/__tests__/components/TourTargets.test.ts (never targets the closed or hidden storage browser, and selects the visible dashboard face on request) --> <!-- @manual -->
5. Outside Dashboard guidance, standalone browser tours follow the browser the user interacts with on the Code Mode Dashboard, including mobile flips and focus transfer. <!-- @impl: web-ui/src/components/tours/GuidedTourHost.tsx::GuidedTourHost --> <!-- @impl: web-ui/src/lib/guided-tours/targets.ts::resolveTour --> <!-- @test: web-ui/src/__tests__/components/TourTargets.test.ts (never targets the closed or hidden storage browser, and selects the visible dashboard face on request) --> <!-- @test: web-ui/src/__tests__/components/GuidedTours.test.tsx (follows the visible mobile browser through both flips and reverse-button focus) -->
6. VS Code guidance appears in Codeflare only after a fresh eligible explicit launch or focus succeeds for the matching session. <!-- @impl: web-ui/src/components/Layout.tsx::openVscodeSession --> <!-- @impl: web-ui/src/components/tours/GuidedTourHost.tsx::GuidedTourHost --> <!-- @test: web-ui/src/__tests__/components/TourTargets.test.ts (shows GitHub and VS Code steps only for available actions) --> <!-- @test: web-ui/src/__tests__/components/GuidedTours.test.tsx (requires a fresh VS Code launch after enabling tours, reset or account changes) --> <!-- @manual -->
7. Follow the Dashboard layout: header controls including profile and Settings, then sessions, summary cards and available browsers. <!-- @impl: web-ui/src/lib/guided-tours/catalogue.ts::catalogue --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (guides GitHub Latest and Storage Usage without cloning in %s) --> <!-- @test: web-ui/src/__tests__/components/GuidedTours.test.tsx (includes both browsers when replaying Dashboard with automatic tours off) -->

**Constraints:**

- The Dashboard tour distinguishes GitHub Latest repository links from the last-changed time that clones into a session, including immediate Vibe startup when no eligible session is running. <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @impl: web-ui/src/lib/guided-tours/catalogue.ts::catalogue --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (guides GitHub Latest and Storage Usage without cloning in %s) -->
- Explain file and folder counts and space used on the Storage Usage card without opening the browser. <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (guides GitHub Latest and Storage Usage without cloning in %s) -->
- Keep reasoning and workflow guidance on the active Vibe controls, separate from terminal, GitHub Browser and storage actions. <!-- @test: web-ui/src/__tests__/components/TourTargets.test.ts (separates the dashboard shortcuts from browser and workspace actions) -->

**Priority:** P1

**Dependencies:** [REQ-TERM-055](#req-term-055-guided-tours)

**Verification:** Automated: [Targets](../../web-ui/src/__tests__/components/TourTargets.test.ts), [Lifecycle](../../web-ui/src/__tests__/components/GuidedTours.test.tsx), [Dashboard](../../web-ui/src/__tests__/components/Dashboard.test.tsx), [Terminal](../../web-ui/src/__tests__/components/Terminal.test.tsx); Manual: [Guided tour entry checks](../../documentation/lanes/terminal-and-ide.md#guided-tour-entry-checks)

**Status:** Implemented

---

### REQ-TERM-061: Vibe composer guidance

**Intent:** Teach the active Vibe controls without interrupting the conversation.

**Applies To:** User

**Acceptance Criteria:**

1. Follow the session header, chat navigation and composer in order. <!-- @impl: web-ui/src/lib/guided-tours/catalogue.ts::catalogue --> <!-- @test: web-ui/src/__tests__/components/GuidedTours.test.tsx (walks Vibe controls without scrolling to past events at %i by %i) -->
2. Highlight only a fully visible Events group, never the transcript. <!-- @impl: web-ui/src/lib/guided-tours/targets.ts::visibleEvent --> <!-- @test: web-ui/src/__tests__/components/GuidedTours.test.tsx (walks Vibe controls without scrolling to past events at %i by %i) -->
3. When chat is compact or the event is hidden, clipped or gone, continue to the prompt without scrolling or expanding history, including on resume. <!-- @impl: web-ui/src/components/tours/GuidedTourHost.tsx::GuidedTourHost --> <!-- @test: web-ui/src/__tests__/components/GuidedTours.test.tsx (walks Vibe controls without scrolling to past events at %i by %i) -->
4. Explain Tasks & Graphs, Validator, Loop and Goal on their individual controls in the current state, distinguishing drafts that require sending from immediate pause or resume actions. <!-- @impl: web-ui/src/lib/guided-tours/catalogue.ts::workflow --> <!-- @test: web-ui/src/__tests__/components/TourTargets.test.ts (targets only the active Vibe prompt and the opened Tasks panel, never a parked editor or a question) -->
5. For enabled Validator, distinguish a short press that drafts the execution graph request from holding and releasing to pause checks. <!-- @impl: web-ui/src/lib/guided-tours/catalogue.ts::workflow --> <!-- @test: web-ui/src/__tests__/components/TourTargets.test.ts (targets only the active Vibe prompt and the opened Tasks panel, never a parked editor or a question) -->

**Notes:** The Vibe walkthrough is documented at [Guided tour entry checks](../../documentation/lanes/terminal-and-ide.md#guided-tour-entry-checks).

**Constraints:** None.

**Priority:** P1

**Dependencies:** [REQ-TERM-056](#req-term-056-guided-tour-entry)

**Verification:** Automated: [GuidedTours](../../web-ui/src/__tests__/components/GuidedTours.test.tsx), [TourTargets](../../web-ui/src/__tests__/components/TourTargets.test.ts)

**Status:** Implemented

---

### REQ-TERM-062: Tasks panel guidance

**Intent:** Show what each task action will do before the user sends a draft.

**Applies To:** User

**Acceptance Criteria:**

1. Walk from counts to Update Tasks and New Task, then a real task row and its dependencies. <!-- @impl: web-ui/src/lib/guided-tours/catalogue.ts::catalogue --> <!-- @test: web-ui/src/__tests__/components/TourTargets.test.ts (targets only the active Vibe prompt and the opened Tasks panel, never a parked editor or a question) -->
2. Explain cleanup eligibility and that both actions prepare drafts without changing tasks. <!-- @impl: web-ui/src/lib/guided-tours/catalogue.ts::catalogue --> <!-- @test: web-ui/src/__tests__/components/TourTargets.test.ts (targets only the active Vibe prompt and the opened Tasks panel, never a parked editor or a question) --> <!-- @test: web-ui/src/__tests__/components/GuidedTours.test.tsx (resumes the retired graph stop at task actions and skips vanished buttons without drafting) -->
3. Center a separate outline inside each button’s tap area. <!-- @impl: web-ui/src/components/tours/TourSpotlight.tsx::SpotlightLayer --> <!-- @test: web-ui/src/__tests__/components/TourSpotlight.test.tsx (centers a task action ring inside its full hit area at width %i) -->
4. Resume progress saved at the retired graph stop at available task actions. <!-- @impl: web-ui/src/components/tours/GuidedTourHost.tsx::GuidedTourHost --> <!-- @test: web-ui/src/__tests__/components/GuidedTours.test.tsx (resumes the retired graph stop at task actions and skips vanished buttons without drafting) -->

**Notes:** The Tasks walkthrough is documented at [Guided tour entry checks](../../documentation/lanes/terminal-and-ide.md#guided-tour-entry-checks).

**Constraints:** None.

**Priority:** P1

**Dependencies:** [REQ-TERM-056](#req-term-056-guided-tour-entry)

**Verification:** Automated: [GuidedTours](../../web-ui/src/__tests__/components/GuidedTours.test.tsx), [TourTargets](../../web-ui/src/__tests__/components/TourTargets.test.ts), [TourSpotlight](../../web-ui/src/__tests__/components/TourSpotlight.test.tsx)

**Status:** Implemented

---

### REQ-TERM-063: Workspace navigation guidance

**Intent:** Follow visible workspace controls in order without opening unrelated actions.

**Applies To:** User

**Acceptance Criteria:**

1. Guide Code from the session header through tabs and layout to the active terminal. <!-- @impl: web-ui/src/lib/guided-tours/catalogue.ts::catalogue --> <!-- @test: web-ui/src/__tests__/components/TourTargets.test.ts (follows Code tabs, switcher cards and storage selection without teaching unavailable actions) -->
2. Explain that VS Code runs in the browser with the same session files and runtime. <!-- @impl: web-ui/src/lib/guided-tours/catalogue.ts::catalogue --> <!-- @test: web-ui/src/__tests__/components/TourTargets.test.ts (targets only the active Vibe prompt and the opened Tasks panel, never a parked editor or a question) -->
3. Show a single return step at the actual editor launcher. <!-- @impl: web-ui/src/lib/guided-tours/targets.ts::visibleSteps --> <!-- @test: web-ui/src/__tests__/components/TourTargets.test.ts (shows GitHub and VS Code steps only for available actions) -->
4. In the switcher, cover creation and available MultiView actions before session cards and menus. <!-- @impl: web-ui/src/lib/guided-tours/targets.ts::visibleSteps --> <!-- @test: web-ui/src/__tests__/components/TourTargets.test.ts (follows Code tabs, switcher cards and storage selection without teaching unavailable actions) -->
5. Opening New Session in the Code switcher guides the newly visible agent choices before later controls without launching a session. <!-- @impl: web-ui/src/components/tours/GuidedTourHost.tsx::GuidedTourHost --> <!-- @test: web-ui/src/__tests__/components/SessionDropdown.test.tsx (guides the newly opened Code agent choices without starting a session) -->
6. For Next, Back, resume and replay, reveal available Settings controls without activating them, in panel order: Appearance, Session Defaults, Integrations, Model Context Protocol, Guided Tours, then Administration for admins, respecting device and access restrictions. <!-- @impl: web-ui/src/components/SettingsPanel.tsx::AccordionSection --> <!-- @impl: web-ui/src/lib/guided-tours/targets.ts::settingsTarget --> <!-- @impl: web-ui/src/lib/guided-tours/catalogue.ts::setting --> <!-- @test: web-ui/src/__tests__/components/SettingsPanel.test.tsx (guides Settings through available controls without changing them (%s)) -->
7. Pause guidance during reset confirmation so Cancel preserves progress and Confirm reset clears it without advancing to Administration. <!-- @impl: web-ui/src/components/tours/GuidedTourHost.tsx::GuidedTourHost --> <!-- @test: web-ui/src/__tests__/components/SettingsPanel.test.tsx (lets an administrator cancel or confirm reset without advancing to Administration) -->

**Notes:** The workspace walkthrough is documented at [Guided tour entry checks](../../documentation/lanes/terminal-and-ide.md#guided-tour-entry-checks).

**Constraints:** None.

**Priority:** P1

**Dependencies:** [REQ-TERM-056](#req-term-056-guided-tour-entry)

**Verification:** Automated: [TourTargets](../../web-ui/src/__tests__/components/TourTargets.test.ts), [SessionDropdown](../../web-ui/src/__tests__/components/SessionDropdown.test.tsx), [SettingsPanel](../../web-ui/src/__tests__/components/SettingsPanel.test.tsx)

**Status:** Implemented

---

### REQ-TERM-065: Operator guidance

**Intent:** Learn the available Operator actions and their consequences in the current view without trying them on real work.

**Applies To:** User

**Acceptance Criteria:**

1. Offer eligible dropdown tabs through Guided Tours in Settings. Let users restart the current view from Operators even with automatic tours off or an empty list. <!-- @impl: web-ui/src/lib/guided-tours/controller.ts::createGuidedTours --> <!-- @impl: web-ui/src/components/tours/OperatorTours.tsx::OperatorTourButton --> <!-- @test: web-ui/src/__tests__/components/OperatorTours.test.tsx (queues the eligible tab from Settings and replays each empty view without activating controls) --> <!-- @test: web-ui/src/__tests__/components/OperatorTours.test.tsx (keeps unavailable Operator tours out of Settings and rejects their replay) -->
2. Explain published versions, updates, private imports and creation in the active chat. Guide only the visible decision without sending, installing, accepting permissions or discarding drafts. <!-- @impl: web-ui/src/lib/guided-tours/operators.ts::operatorTours --> <!-- @test: web-ui/src/__tests__/components/OperatorTours.test.tsx (guides a published release and private imports without installing or reading inputs) --> <!-- @test: web-ui/src/__tests__/components/OperatorTours.test.tsx (explains bulk updates only in the visible tab and never checks consent or follows a hidden editor) --> <!-- @test: web-ui/src/__tests__/components/OperatorTours.test.tsx (yields to creation drafts, preserves them behind discard and never sends to a chat) -->
3. Guide installation setup, manual enablement, schedule consent, delegated review, submission, one-time execution, recovery and removal separately. Explain the effects of each choice without making it. <!-- @impl: web-ui/src/lib/guided-tours/targets.ts::operatorView --> <!-- @test: web-ui/src/__tests__/components/OperatorTours.test.tsx (separates enablement, delegated consent, setup, submission, one run and irreversible copy removal) -->
4. Explain management registration, access, users and groups, limits, shared configurations, versions, permissions and policy only where available. Do not copy entered credentials or identities into guidance. <!-- @impl: web-ui/src/components/tours/OperatorTours.tsx::OperatorManagementTours --> <!-- @test: web-ui/src/__tests__/components/OperatorTours.test.tsx (guides only granted management actions and keeps unrevealed policy fields out of the tour) --> <!-- @test: web-ui/src/__tests__/components/OperatorTours.test.tsx (explains registration, grants and source limits without saving or disclosing credentials or directory entries) -->
5. Guide administrators through review, delegated decisions, update checks, publication, removal and restoration. Distinguish approval from audience selection and shared execution. <!-- @impl: web-ui/src/lib/guided-tours/operators.ts::operatorTours --> <!-- @test: web-ui/src/__tests__/components/OperatorTours.test.tsx (guides version review, delegation evidence and owned activity without deciding or continuing work) --> <!-- @test: web-ui/src/__tests__/components/OperatorTours.test.tsx (targets only visible evidence, update checks, publication and removal controls in the current surface) -->
6. Guide Runs and My activity through notification scope, status, results, diagnostics and evidence. Distinguish external results from an available owned session. Tour navigation never acknowledges, starts, resumes or cancels work. <!-- @impl: web-ui/src/lib/guided-tours/operators.ts::operatorTours --> <!-- @test: web-ui/src/__tests__/components/OperatorTours.test.tsx (never presents a GitHub result as the owned session, linked=%s) --> <!-- @impl: web-ui/src/lib/guided-tours/targets.ts::visibleSteps --> <!-- @test: web-ui/src/__tests__/components/OperatorTours.test.tsx (explains unread scope, status, result and diagnostics without marking, cancelling or opening evidence) --> <!-- @test: web-ui/src/__tests__/components/OperatorTours.test.tsx (guides version review, delegation evidence and owned activity without deciding or continuing work) -->
7. Keep guidance reachable on narrow and wide screens. Yield to input, respect blocking dialogs and dismiss the tour before its enclosing view, restoring focus to the launcher after manual replay. <!-- @impl: web-ui/src/components/tours/GuidedTourHost.tsx::GuidedTourHost --> <!-- @impl: web-ui/src/components/tours/TourSpotlight.tsx::SpotlightLayer --> <!-- @test: web-ui/src/__tests__/components/OperatorTours.test.tsx (resumes Runs, restarts in place and dismisses before the dropdown handles Escape) --> <!-- @test: web-ui/src/__tests__/components/OperatorTours.test.tsx (yields to input before account progress arrives and permits an explicit restart) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyOperatorLayouts) -->

**Notes:** [Operator walkthroughs](../../documentation/lanes/operators.md#operator-guided-tours) describe where to start each tour.

**Constraints:** Nested editors, reviews and confirmations require explicit tour entry. Tour progress grants no access to Operators, directory entries or results.

**Priority:** P1

**Dependencies:** [REQ-TERM-055](#req-term-055-guided-tours), [REQ-TERM-057](#req-term-057-guided-tours-in-settings), [REQ-TERM-060](#req-term-060-guided-tour-spotlight)

**Verification:** Automated: [Operator tours](../../web-ui/src/__tests__/components/OperatorTours.test.tsx), [Chromium Operator layouts](../../scripts/ci/smoke-pi-web-system-rows.mjs)

**Status:** Implemented

---

### REQ-TERM-059: Dashboard browser guidance

**Intent:** Learn to use the browsers in Code Mode without first opening a separate tour.

**Applies To:** User

**Acceptance Criteria:**

1. The Code Mode Dashboard tour explains available GitHub Browser and Storage Browser controls without prior interaction. <!-- @impl: web-ui/src/lib/guided-tours/catalogue.ts::dashboardBrowser --> <!-- @impl: web-ui/src/lib/guided-tours/targets.ts::browserTarget --> <!-- @test: web-ui/src/__tests__/components/TourTargets.test.ts (guides only available Code browser controls, independently of the summary cards) --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (guides GitHub Latest and Storage Usage without cloning in %s) -->
2. On mobile, Next and Back reveal the relevant browser before highlighting its control. <!-- @impl: web-ui/src/components/Dashboard.tsx::bindBrowserBand --> <!-- @impl: web-ui/src/components/tours/GuidedTourHost.tsx::GuidedTourHost --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (walks both Code dashboard browsers on mobile without opening a separate tour) -->
3. A manual mobile switch during browser guidance keeps the chosen browser visible with focus on its reverse control. <!-- @impl: web-ui/src/components/Dashboard.tsx::flipTo --> <!-- @impl: web-ui/src/components/tours/GuidedTourHost.tsx::GuidedTourHost --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (walks both Code dashboard browsers on mobile without opening a separate tour) -->
4. Dashboard guidance, including replay, preserves each standalone browser tour’s progress. <!-- @impl: web-ui/src/components/tours/GuidedTourHost.tsx::GuidedTourHost --> <!-- @test: web-ui/src/__tests__/components/GuidedTours.test.tsx (includes both browsers when replaying Dashboard with automatic tours off) --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (walks both Code dashboard browsers on mobile without opening a separate tour) -->
5. In both Dashboard and standalone guidance, follow the Storage toolbar from left to right, placing Sync before Show hidden files when both are available. <!-- @impl: web-ui/src/lib/guided-tours/catalogue.ts::storageSteps --> <!-- @test: web-ui/src/__tests__/components/TourTargets.test.ts (guides only available Code browser controls, independently of the summary cards) -->
6. In both tours, follow GitHub toolbar refresh and connection actions with repository controls. <!-- @impl: web-ui/src/lib/guided-tours/catalogue.ts::catalogue --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (walks both Code dashboard browsers on mobile without opening a separate tour) -->
7. In standalone Storage, follow the toolbar with available file and selection actions in display order. <!-- @impl: web-ui/src/lib/guided-tours/targets.ts::visibleSteps --> <!-- @test: web-ui/src/__tests__/components/TourTargets.test.ts (follows Code tabs, switcher cards and storage selection without teaching unavailable actions) -->

**Constraints:**

- If the chosen browser has no available step, pause Dashboard guidance rather than switching back. <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (walks both Code dashboard browsers on mobile without opening a separate tour) -->

**Priority:** P1

**Dependencies:** [REQ-TERM-056](#req-term-056-guided-tour-entry), [REQ-GITHUB-010](github.md#req-github-010-mobile-github-and-storage-face-switching)

**Verification:** Automated: [Dashboard](../../web-ui/src/__tests__/components/Dashboard.test.tsx), [Targets](../../web-ui/src/__tests__/components/TourTargets.test.ts), [Lifecycle](../../web-ui/src/__tests__/components/GuidedTours.test.tsx); Manual: [Guided tour entry checks](../../documentation/lanes/terminal-and-ide.md#guided-tour-entry-checks)

**Status:** Implemented

---

### REQ-TERM-057: Guided Tours in Settings

**Intent:** Control when guidance appears and revisit features without changing setup.

**Applies To:** User

**Acceptance Criteria:**

1. Settings → Guided Tours displays available tour statuses and keeps Guided Setup accessible independently of tour loading. <!-- @impl: web-ui/src/components/SettingsPanel.tsx::SettingsPanel --> <!-- @impl: web-ui/src/components/settings/GuidedToursSection.tsx::GuidedToursSection --> <!-- @test: web-ui/src/__tests__/components/SettingsPanel.test.tsx (shows available tour progress and starts Settings without closing) --> <!-- @test: web-ui/src/__tests__/components/SettingsPanel.test.tsx (exposes Guided Setup and accordion targets without a controller) --> <!-- @test: web-ui/src/__tests__/components/SettingsPanel.test.tsx (keeps Guided Setup available while loading and retries tour errors) -->
2. Start, Resume and Replay work even with automatic tours off; the Settings tour runs in place. <!-- @impl: web-ui/src/components/settings/GuidedToursSection.tsx::GuidedToursSection --> <!-- @impl: web-ui/src/lib/guided-tours/controller.ts::createGuidedTours --> <!-- @test: web-ui/src/__tests__/components/SettingsPanel.test.tsx (shows available tour progress and starts Settings without closing) --> <!-- @test: web-ui/src/__tests__/components/SettingsPanel.test.tsx (allows manual tours with automatic tours off and cancels a queued tour) --> <!-- @test: web-ui/src/__tests__/components/GuidedTours.test.tsx (remembers dismissal across visits and permits manual replay with automatic tours off) -->
3. Other requests close Settings and wait until the matching feature opens unless cancelled. <!-- @impl: web-ui/src/components/settings/GuidedToursSection.tsx::GuidedToursSection --> <!-- @test: web-ui/src/__tests__/components/SettingsPanel.test.tsx (closes Settings before %s) --> <!-- @impl: web-ui/src/lib/guided-tours/controller.ts::createGuidedTours --> <!-- @test: web-ui/src/__tests__/components/SettingsPanel.test.tsx (allows manual tours with automatic tours off and cancels a queued tour) --> <!-- @test: web-ui/src/__tests__/components/GuidedTours.test.tsx (queues a requested tour until its screen opens and retries a failed save) --> <!-- @impl: web-ui/src/components/tours/GuidedTourHost.tsx::GuidedTourHost -->
4. Returning to the tab restores the active manual step without changing the automatic preference. <!-- @impl: web-ui/src/components/tours/GuidedTourHost.tsx::GuidedTourHost --> <!-- @impl: web-ui/src/lib/guided-tours/controller.ts::createGuidedTours --> <!-- @test: web-ui/src/__tests__/components/GuidedTours.test.tsx (restores the manual step after a tab switch with automatic tours off) -->
5. Only a confirmed reset clears all progress and restores automatic tours. <!-- @impl: web-ui/src/components/settings/GuidedToursSection.tsx::GuidedToursSection --> <!-- @impl: web-ui/src/lib/guided-tours/controller.ts::createGuidedTours --> <!-- @test: web-ui/src/__tests__/components/SettingsPanel.test.tsx (confirms only tour progress reset and lets Escape cancel without closing Settings) --> <!-- @test: web-ui/src/__tests__/components/GuidedTours.test.tsx (remembers dismissal across visits and permits manual replay with automatic tours off) -->
6. Failed or malformed reads never start a tour; Settings offers Retry after a read or save failure. <!-- @impl: web-ui/src/api/guided-tours.ts::getTourProgress --> <!-- @impl: web-ui/src/lib/guided-tours/controller.ts::createGuidedTours --> <!-- @test: web-ui/src/__tests__/api/guided-tours.test.ts (reads authenticated progress and rejects malformed responses) --> <!-- @test: web-ui/src/__tests__/api/guided-tours.test.ts (patches one command at a time and propagates failures) --> <!-- @test: web-ui/src/__tests__/components/GuidedTours.test.tsx (does not start over typing or on a failed read; retries and isolates account changes) --> <!-- @test: web-ui/src/__tests__/components/GuidedTours.test.tsx (queues a requested tour until its screen opens and retries a failed save) --> <!-- @test: web-ui/src/__tests__/components/SettingsPanel.test.tsx (keeps Guided Setup available while loading and retries tour errors) --> <!-- @impl: web-ui/src/components/settings/GuidedToursSection.tsx::GuidedToursSection -->
7. Changing accounts replaces prior progress and ignores late responses from the previous account. <!-- @impl: web-ui/src/lib/guided-tours/controller.ts::createGuidedTours --> <!-- @test: web-ui/src/__tests__/components/GuidedTours.test.tsx (ignores a late read for an account that is no longer active) --> <!-- @test: web-ui/src/__tests__/components/GuidedTours.test.tsx (does not start over typing or on a failed read; retries and isolates account changes) -->

**Constraints:** None.

**Priority:** P1

**Dependencies:** [REQ-TERM-056](#req-term-056-guided-tour-entry)

**Verification:** Automated: [Settings](../../web-ui/src/__tests__/components/SettingsPanel.test.tsx), [Lifecycle](../../web-ui/src/__tests__/components/GuidedTours.test.tsx), [Tour client](../../web-ui/src/__tests__/api/guided-tours.test.ts)

**Status:** Implemented

---

### REQ-TERM-058: Account tour progress

**Intent:** Keep tour progress and the automatic preference independent and private to each account.

**Applies To:** User

**Acceptance Criteria:**

1. Reading or changing progress requires authenticated active access. <!-- @impl: src/routes/preferences.ts::app.get('/tours', --> <!-- @impl: src/routes/preferences.ts::app.patch('/tours', --> <!-- @test: src/__tests__/routes/guided-tours.test.ts (requires active access for reads and writes) -->
2. An account without saved preferences starts with automatic tours enabled and no progress. <!-- @impl: src/lib/guided-tour-storage.ts::readTourProgress --> <!-- @test: src/__tests__/routes/guided-tours.test.ts (keeps independent tours and automatic choice across rapid steps) -->
3. Saving a tour or the automatic preference preserves the other entries, including during rapid updates. Operator views use independent slots, not record identifiers. <!-- @impl: src/lib/guided-tours.ts::operatorTourIds --> <!-- @test: src/__tests__/routes/guided-tours.test.ts (keeps Operator tab, editor and administrator progress separate without accepting record identifiers) --> <!-- @test: web-ui/src/__tests__/api/guided-tours.test.ts (accepts Operator progress alongside workspace tours and rejects unrelated Operator slots) --> <!-- @impl: src/lib/guided-tour-storage.ts::patchTourProgress --> <!-- @test: src/__tests__/routes/guided-tours.test.ts (keeps independent tours and automatic choice across rapid steps) -->
4. Invalid or mixed commands are rejected without mutation. <!-- @impl: src/lib/guided-tour-storage.ts::tourUpdate --> <!-- @test: src/__tests__/routes/guided-tours.test.ts (rejects mixed commands, prototype keys and malformed identifiers without mutation) -->
5. Reset removes only the authenticated owner’s tour data. <!-- @impl: src/lib/guided-tour-storage.ts::patchTourProgress --> <!-- @impl: src/lib/guided-tour-storage.ts::deleteTourProgress --> <!-- @test: src/__tests__/routes/guided-tours.test.ts (resets only the authenticated owner without changing setup, tips or preferences) -->
6. Account deletion clears only the removed owner’s tour data. <!-- @impl: src/lib/guided-tour-storage.ts::deleteTourProgress --> <!-- @impl: src/lib/user-cleanup.ts::deleteUserKvEntries --> <!-- @test: src/__tests__/lib/user-cleanup.test.ts (erases guided tours only for the removed account) -->

**Constraints:**

- Persist stable step IDs or `completed`/`dismissed` per [typed tour ID](../../src/lib/guided-tours.ts) in account-scoped D1 storage ([migration 0017](../../migrations/usage/0017_guided_tours.sql)).
- Keep Guided Setup, dashboard tips and other preferences independent.

**Priority:** P1

**Dependencies:** None.

**Verification:** Automated: [Tour routes](../../src/__tests__/routes/guided-tours.test.ts), [Tour client](../../web-ui/src/__tests__/api/guided-tours.test.ts), [Account deletion](../../src/__tests__/lib/user-cleanup.test.ts)

**Status:** Implemented

---

### REQ-TERM-064: Full-screen sessions

**Intent:** Let users use the entire window for Vibe and Code without changing sessions or browser chrome.

**Applies To:** User

**Acceptance Criteria:**

1. Settings → Appearance offers **Full-screen sessions**, off by default and remembered in this browser. <!-- @impl: web-ui/src/components/settings/AppearanceSection.tsx::AppearanceSection --> <!-- @impl: web-ui/src/lib/settings.ts::defaultSettings --> <!-- @test: web-ui/src/__tests__/components/SettingsPanel.test.tsx (REQ-TERM-064: full-screen sessions default off and persist in this browser) -->
2. On tablets and desktops, changing the switch immediately expands or restores the current single Vibe or untiled Code workspace without reloading it. <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @impl: web-ui/src/components/SettingsPanel.tsx::SettingsPanel --> <!-- @impl: web-ui/src/styles/pi-web-chat.css::.layout-workspace--full --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (REQ-TERM-064: resizes the same Vibe conversation live without losing its draft) --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (REQ-TERM-016: restores the single Code frame after tiling and MultiView) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyRows) -->
3. Phones, active tiling and MultiView use the full workspace regardless of the switch. <!-- @impl: web-ui/src/lib/session-presentation.ts::usesCodeFrame --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyCodeFrame) --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (REQ-TERM-016: restores the single Code frame after tiling and MultiView) -->
4. Empty Vibe keeps its compact composer; the keyboard inset applies only once. <!-- @impl: web-ui/src/styles/pi-web-chat.css::.layout-workspace--full --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->

**Constraints:** None.

**Priority:** P2

**Dependencies:** [REQ-AGENT-019](agents.md#req-agent-019-branded-settings-ui)

**Verification:** Automated: [Settings](../../web-ui/src/__tests__/components/SettingsPanel.test.tsx), [Live layout](../../web-ui/src/__tests__/components/Layout.test.tsx), [Browser geometry](../../scripts/ci/smoke-pi-web-system-rows.mjs); Manual: [Desktop and mobile layout](../../documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout)

**Status:** Implemented

---

### REQ-TERM-016: Terminal Pane Reconnect and Resize Authority

**Intent:** Visible panes reconnect within the current workspace without disrupting another browser’s resize ownership or allowing stale cleanup to close the newer connection. Connection ownership by visibility is defined in [REQ-TERM-011](#req-term-011-visible-terminal-panes-own-websocket-connections).

**Applies To:** User

**Acceptance Criteria:**

1. Browser visibility return reconnects only visible panes in the current workspace or the single confirmed Code destination allowed by REQ-TERM-011. <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (REQ-TERM-011: reconnects only visible tiled slots after visibility return) --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (keeps Vibe visible after Host confirms Code until its terminal attaches) -->
2. On focused-window activation, qualifying interaction or window focus, the eligible pane claims resize authority before sending dimensions and replays valid claims on retry. With the keyboard closed, mobile return sends the current grid first, without a tap. <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (REQ-TERM-016: mobile return publishes the fitted grid before a tap (keyboard: %s)) --> <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> <!-- @impl: web-ui/src/stores/terminal.ts::claimResizeAuthority --> <!-- @test: web-ui/src/__tests__/stores/terminal.test.ts (REQ-TERM-011 / REQ-TERM-016 AC2: resends focused resize authority after a retry reconnect opens) --> <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (REQ-TERM-016: sends resize authority only for eligible browser activity (%s)) -->
3. Cleanup from a stale connection owner cannot dispose the newer WebSocket or input handler for the same visible terminal. <!-- @impl: web-ui/src/stores/terminal.ts::connect --> <!-- @test: web-ui/src/__tests__/stores/terminal.test.ts (REQ-TERM-012: stale cleanup from an older connection cannot close a newer connection for the same terminal) -->
4. Only a visible, connected terminal with measurable bounds sends its fitted size. Delayed layout passes skip parked and unrevealed panes. <!-- @impl: web-ui/src/stores/terminal.ts::getResizableTerminal --> <!-- @test: web-ui/src/__tests__/stores/terminal.test.ts (REQ-TERM-016: delayed layout cannot resize a %s pane) --> <!-- @test: web-ui/src/__tests__/stores/terminal.test.ts (REQ-TERM-016: a socket opening before layout does not publish the stale grid) --> <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> <!-- @impl: web-ui/src/stores/terminal.ts::resize --> <!-- @test: host/__tests__/session-resize-authority.test.js (REQ-TERM-016: accepts resize frames only from the foreground WebSocket owner) -->
5. Pane focus loss, browser blur, or document hiding cancels queued resize claims before the socket opens. <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> <!-- @impl: web-ui/src/stores/terminal.ts::clearPendingResizeAuthority --> <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (REQ-TERM-016: clears a queued resize-authority claim when the pane loses focus) --> <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (REQ-TERM-016: sends resize authority only for eligible browser activity (%s)) -->
6. A visible Herdr surface returning from browser background forces a full current-pane repaint even when its fitted dimensions did not change. <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (forces a repaint and same-size PTY resize when a hidden page becomes visible) -->
7. A replacement pane that reconnects before the previous owner disconnects uses its latest fitted dimensions once resize authority transfers, including subsequent terminal restoration. <!-- @impl: host/src/session.ts::resize --> <!-- @impl: host/src/session.ts::detach --> <!-- @test: host/__tests__/session-resize-authority.test.js (REQ-TERM-016: applies a replacement pane resize when authority transfers after overlapping reconnects) -->

**Constraints:**

- Above 640 CSS px, single Code (header, tabs and terminal) matches [populated Vibe](agents.md#req-agent-287-empty-and-restored-vibe-layout). <!-- @impl: web-ui/src/styles/pi-web-chat.css::.layout-workspace--framed --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyCodeFrame) -->
- In framed Code, match [tablet Chat](agents.md#req-agent-292-tablet-chat-keyboard-fit): halve the top gutter respecting safe areas, fit above the keyboard up to the frame cap without double clearance, and recenter on close. <!-- @impl: web-ui/src/styles/pi-web-chat.css::.layout-workspace--framed[data-workspace-keyboard='open'] --> <!-- @impl: web-ui/src/components/Layout.tsx::workspaceKeyboardInset --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyCodeFrame) --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (REQ-TERM-016: fits tablet Code to the keyboard and recenters on close) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->
- Only the primary Classic Pi terminal base is fully transparent. <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> <!-- @test: web-ui/src/__tests__/components/Terminal.test.tsx (REQ-TERM-016: only the primary Classic Pi terminal has a transparent base) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->
- Text, cursor, selection and explicit backgrounds stay opaque except [Codeflare fills](#req-term-054-classic-pi-theme). <!-- @impl: web-ui/src/styles/terminal.css::.terminal-container--pi --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyClassicTheme) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->
- Fit the grid without shrinking [branded type](setup.md#req-setup-037-workspace-ui-scale). <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->
- Above phone width, returning to untiled Code restores the [chosen frame size](#req-term-064-full-screen-sessions); pickers and extra tabs never expand it. <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (REQ-TERM-016: restores the single Code frame after tiling and MultiView) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->
- Phones, active MultiView and active Classic tiling fill the workspace. <!-- @impl: web-ui/src/lib/session-presentation.ts::usesCodeFrame --> <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @impl: web-ui/src/styles/pi-web-chat.css::.layout-workspace--framed --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyCodeFrame) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->
- Passive refreshes, refits and visibility repaints preserve PTY resize ownership. <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (REQ-TERM-016: mobile return publishes the fitted grid before a tap (keyboard: %s)) --> <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (REQ-TERM-016: sends resize authority only for eligible browser activity (%s)) --> <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (forces a repaint and same-size PTY resize when a hidden page becomes visible) --> <!-- @test: host/__tests__/session-resize-authority.test.js (REQ-TERM-016: accepts resize frames only from the foreground WebSocket owner) -->
- Deferred desktop terminal focus resumes only when the eligible pane and browser are foregrounded, subject to focus preservation. <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (REQ-TERM-016: sends resize authority only for eligible browser activity (%s)) -->

- Only the current session generation’s single rendered, Host-confirmed Code handoff destination may reconnect while hidden.
- Dashboard status depends on polling/storage, not terminal side effects.

**Priority:** P0

**Dependencies:** [REQ-TERM-011](#req-term-011-visible-terminal-panes-own-websocket-connections)

**Verification:** Automated: [Terminal.test.tsx](../../web-ui/src/__tests__/components/Terminal.test.tsx), [session-resize-authority.test.js](../../host/__tests__/session-resize-authority.test.js), [Layout.test.tsx](../../web-ui/src/__tests__/components/Layout.test.tsx), [TerminalArea.test.tsx](../../web-ui/src/__tests__/components/TerminalArea.test.tsx), [useTerminal.test.ts](../../web-ui/src/__tests__/hooks/useTerminal.test.ts), [terminal.test.ts](../../web-ui/src/__tests__/stores/terminal.test.ts); Manual: [Check desktop and mobile layout](../../documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout)

**Status:** Implemented

---

### REQ-TERM-017: MultiView Pane Focus and Input Routing

**Intent:** Each [MultiView](#req-term-012-multiview-virtual-session-workspace) member exposes one Vibe or Code surface without nested tabs. Moving focus routes input without remounting or reconnecting panes.

**Applies To:** User

**Acceptance Criteria:**

1. Clicking a MultiView pane changes the focused pane. <!-- @impl: web-ui/src/components/TerminalGrid.tsx::TerminalGrid --> <!-- @test: web-ui/src/__tests__/components/TerminalGrid.test.tsx (REQ-TERM-007: renders the requested layout slots and routes pane clicks) -->
2. Touching a MultiView pane changes the focused pane, including inside Chat. <!-- @impl: web-ui/src/components/PiWebChat.tsx::StockChatFrame --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (REQ-TERM-017: Vibe panes keep separate drafts and focus without terminal reconnects) --> <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> <!-- @impl: web-ui/src/components/TerminalArea.tsx::TerminalArea --> <!-- @test: web-ui/src/__tests__/components/TerminalArea.test.tsx (REQ-TERM-017: routes direct terminal touch activation to MultiView pane focus) --> <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (REQ-MOB-022 AC1/AC3: activates the pane and snaps Pi fullscreen history before opening mobile input) -->
3. Changing focused pane does not remount panes or reconnect their WebSockets. <!-- @impl: web-ui/src/components/TerminalArea.tsx::multiViewGridPanes --> <!-- @impl: web-ui/src/components/TerminalArea.tsx::sessionNamesById --> <!-- @impl: web-ui/src/components/TerminalGrid.tsx::TerminalGrid --> <!-- @impl: web-ui/src/stores/terminal-workspace.ts::setFocusedPane --> <!-- @impl: web-ui/src/components/Terminal.tsx::Terminal --> <!-- @test: web-ui/src/__tests__/components/TerminalArea.test.tsx (REQ-TERM-012: changes MultiView pane focus without remounting terminal panes) --> <!-- @manual: MultiView focus continuity acceptance -->
4. Each MultiView member gets one surface, with no terminal behind a Vibe pane. <!-- @impl: web-ui/src/components/Layout.tsx::visibleTerminalKeys --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (REQ-TERM-017: Vibe panes keep separate drafts and focus without terminal reconnects) --> <!-- @impl: web-ui/src/components/TerminalArea.tsx::TerminalArea --> <!-- @test: web-ui/src/__tests__/components/TerminalArea.test.tsx (REQ-TERM-012: renders one connected terminal pane for each visible MultiView member) -->
5. MultiView displays no nested terminal tab controls. <!-- @impl: web-ui/src/components/TerminalArea.tsx::TerminalArea --> <!-- @test: web-ui/src/__tests__/components/TerminalArea.test.tsx (REQ-TERM-012: renders one connected terminal pane for each visible MultiView member) -->
6. Keyboard input targets the focused MultiView pane even though no single session is active. <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> <!-- @impl: web-ui/src/lib/terminal-mobile-input.ts::setupMobileInput --> <!-- @test: web-ui/src/__tests__/lib/terminal-mobile-input.test.ts (REQ-TERM-017 AC6: sends keyboard input only to the focused MultiView pane without an active session) -->
7. Floating terminal controls target only a focused Code pane, never Vibe. <!-- @impl: web-ui/src/components/TerminalArea.tsx::TerminalArea --> <!-- @impl: web-ui/src/components/FloatingTerminalButtons.tsx::FloatingTerminalButtons --> <!-- @impl: web-ui/src/components/Layout.tsx::handleOpenMultiView --> <!-- @test: web-ui/src/__tests__/components/FloatingTerminalButtons.test.tsx (REQ-TERM-012: sends floating-button keys to the focused MultiView pane when activeSessionId is null) -->

**Constraints:**

- MultiView is frontend workspace state and must not be sent to backend session lifecycle, terminal route validation, storage, quota, or metrics APIs as a real session ID.
- MultiView membership is local browser state unless a future requirement adds cross-browser workspace sync.

**Priority:** P1

**Dependencies:** [REQ-TERM-012](#req-term-012-multiview-virtual-session-workspace)

**Verification:** Automated: [Mixed and Vibe workspaces](../../web-ui/src/__tests__/components/Layout.test.tsx), [terminal-workspace.test.ts](../../web-ui/src/__tests__/stores/terminal-workspace.test.ts), [TerminalArea.test.tsx](../../web-ui/src/__tests__/components/TerminalArea.test.tsx), [TerminalGrid.test.tsx](../../web-ui/src/__tests__/components/TerminalGrid.test.tsx), [Dashboard.test.tsx](../../web-ui/src/__tests__/components/Dashboard.test.tsx), [FloatingTerminalButtons.test.tsx](../../web-ui/src/__tests__/components/FloatingTerminalButtons.test.tsx), [terminal-mobile-input.test.ts](../../web-ui/src/__tests__/lib/terminal-mobile-input.test.ts); Manual: [MultiView focus continuity acceptance](../../documentation/lanes/terminal-and-ide.md#multiview-focus-continuity-acceptance)

**Status:** Implemented

---

### REQ-TERM-018: MultiView Reopen and Close

**Intent:** Beyond the initial selection flow ([REQ-TERM-013](#req-term-013-multiview-selection-flow)), reopening an existing MultiView opens the same virtual workspace rather than creating another, and closing it from the session switcher deactivates the virtual workspace and closes the dropdown.

**Applies To:** User

**Acceptance Criteria:**

1. After viewing one session alone, the header shortcut and Return to MultiView in the switcher restore the same saved layout and focused pane. <!-- @impl: web-ui/src/components/SessionSwitcher.tsx::SessionSwitcher --> <!-- @impl: web-ui/src/components/Layout.tsx::handleOpenMultiView --> <!-- @test: web-ui/src/__tests__/components/SessionDropdown.test.tsx (REQ-TERM-018: one tap restores the same split and focus after viewing one member alone) --> <!-- @test: web-ui/src/__tests__/components/SessionDropdown.test.tsx (REQ-TERM-012: reopens saved members from either session mode) --> <!-- @test: web-ui/src/__tests__/components/SessionSwitcher.test.tsx (REQ-TERM-018: hides the saved-layout shortcut on mobile and while viewing the grid) -->
2. Remove layout in the current grid’s MultiView options clears the layout, closes the switcher and returns to Dashboard without stopping or deleting sessions. <!-- @impl: web-ui/src/components/Layout.tsx::handleCloseMultiView --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (REQ-TERM-012: deactivates MultiView through the Layout-owned header callback) --> <!-- @impl: web-ui/src/components/SessionDropdown.tsx::SessionDropdown --> <!-- @test: web-ui/src/__tests__/components/SessionDropdown.test.tsx (REQ-TERM-018: only Remove layout dismisses the current grid without stopping sessions) --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (REQ-TERM-012: Code can open and close MultiView with Vibe saved for Dashboard) -->
3. Escape dismisses MultiView options and returns focus to their trigger without removing the layout. <!-- @impl: web-ui/src/components/SessionDropdown.tsx::SessionDropdown --> <!-- @test: web-ui/src/__tests__/components/SessionDropdown.test.tsx (REQ-TERM-018: only Remove layout dismisses the current grid without stopping sessions) --> <!-- @impl: web-ui/src/components/MultiViewActionRow.tsx::MultiViewActionRow -->
4. In Vibe and Code, the switcher lists saved members and marks the displayed grid Current. <!-- @impl: web-ui/src/components/SessionDropdown.tsx::SessionDropdown --> <!-- @impl: web-ui/src/components/MultiViewActionRow.tsx::MultiViewActionRow --> <!-- @test: web-ui/src/__tests__/components/SessionDropdown.test.tsx (REQ-TERM-018: one tap restores the same split and focus after viewing one member alone) -->

**Constraints:**

- Stopped sessions are not selectable for MultiView.
- Capacity decisions must come from a shared viewport-capacity helper.

**Priority:** P1

**Dependencies:** [REQ-TERM-013](#req-term-013-multiview-selection-flow)

**Verification:** Automated: [SessionDropdown.test.tsx](../../web-ui/src/__tests__/components/SessionDropdown.test.tsx), [SessionSwitcher.test.tsx](../../web-ui/src/__tests__/components/SessionSwitcher.test.tsx), [Layout.test.tsx](../../web-ui/src/__tests__/components/Layout.test.tsx)

**Status:** Implemented

---

## Herdr browser compatibility

### REQ-TERM-031: Herdr notification compatibility boundary

**Intent:** Herdr terminals preserve Codeflare's fixed attention-event trust model when inner terminal control bytes are unavailable to the outer surface.

**Applies To:** User

**Acceptance Criteria:**

1. Managed Pi and Claude producers preserve their fixed attention events inside Herdr, while non-Herdr terminals retain existing native behavior. <!-- @impl: preseed/agents/pi/extensions/native-notifications.ts::emitAttention --> <!-- @impl: entrypoint.sh::HERDR_NOTIFICATION_HOOKS --> <!-- @test: src/__tests__/lib/pi-native-notifications.test.ts (uses the fixed loopback helper instead of OSC bytes inside Herdr) --> <!-- @test: src/__tests__/lib/pi-native-notifications.test.ts (uses the fixed ingress for Goal blocked in Herdr) --> <!-- @test: host/__tests__/entrypoint-hooks-merge.test.js (REQ-TERM-026 AC1: Claude keeps native Ghostty notifications and adds only the fixed Herdr permission hook) -->
2. Only authenticated fixed-kind events from the primary runtime enter notification coordination; malformed, unknown, oversized, or non-primary events are rejected. <!-- @impl: host/src/request-router.ts::createRequestHandler --> <!-- @test: host/__tests__/request-router.test.js (rejects missing auth, unknown kinds, non-primary identity, extra and duplicate keys) --> <!-- @test: host/__tests__/request-router.test.js (rejects oversized bodies before enqueue) -->
3. Accepted events follow the kind-specific [delivery policy](#req-term-023-away-only-agent-notification-delivery), including its expiry and idle-isolation rules, without carrying display prose. <!-- @impl: host/src/session.ts::enqueueAgentEvent --> <!-- @impl: host/src/agent-events.ts::AgentEventQueue --> <!-- @test: host/__tests__/request-router.test.js (accepts one fixed primary-runtime kind without recording arbitrary prose) --> <!-- @test: host/__tests__/agent-events.test.js (classified input cancels pending, eligible, and drained-unacknowledged events) -->

**Constraints:**

- Herdr mode is selected only by `HERDR_ENV=1`; managed producers invoke `/usr/local/bin/codeflare-agent-event` rather than inner OSC 777.
- The helper and Bearer-protected loopback ingress accept `input-required` and `goal-blocked`, in an enum-only request for terminal ID `1`. <!-- @impl: image/herdr/codeflare-agent-event::goal-blocked --> <!-- @impl: host/src/request-router.ts::createRequestHandler -->
- Completion and failure state belong to the Herdr status monitor, not this helper ingress.
- Prompts, output, paths, credentials, arbitrary display text, user activity, and terminal content never cross or are logged by ingress.

**Priority:** P1

**Dependencies:** [REQ-TERM-023](#req-term-023-away-only-agent-notification-delivery), [REQ-SEC-024](security.md#req-sec-024-agent-notification-delivery-trust-boundaries)

**Verification:** Automated: [Pi producers](../../src/__tests__/lib/pi-native-notifications.test.ts), [entrypoint-hooks-merge.test.js](../../host/__tests__/entrypoint-hooks-merge.test.js), [request-router.test.js](../../host/__tests__/request-router.test.js), [agent-events.test.js](../../host/__tests__/agent-events.test.js)

**Status:** Implemented

---

### REQ-TERM-032: Herdr clipboard compatibility boundary

**Intent:** Explicit Herdr copy and paste actions bridge the browser clipboard while retaining bounded OSC 52 parsing and browser permission authority.

**Applies To:** User

**Acceptance Criteria:**

1. The terminal clipboard parser accepts bounded standard-selector base64 containing valid UTF-8. <!-- @impl: web-ui/src/lib/osc52.ts::parseOsc52ClipboardWrite --> <!-- @test: web-ui/src/__tests__/lib/osc52.test.ts (decodes a bounded standard clipboard UTF-8 write) -->
2. The parser rejects reads, malformed data, unsupported selectors, and invalid UTF-8. <!-- @impl: web-ui/src/lib/osc52.ts::parseOsc52ClipboardWrite --> <!-- @test: web-ui/src/__tests__/lib/osc52.test.ts (rejects query, selector, malformed, or invalid UTF-8 payload %s) -->
3. The parser rejects decoded content above the fixed byte limit. <!-- @impl: web-ui/src/lib/osc52.ts::parseOsc52ClipboardWrite --> <!-- @test: web-ui/src/__tests__/lib/osc52.test.ts (rejects decoded content above the fixed byte limit) -->
4. Visible Herdr panes forward accepted OSC 52 writes to the browser clipboard even when the separate desktop right-click paste setting is disabled, because Herdr copy is an explicit user action. A hidden retained pane consumes the output without writing or replaying it. <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (consumes Herdr clipboard output without writing while the retained pane is hidden) --> <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (REQ-TERM-032: writes Herdr OSC 52 copy output even when desktop paste access is disabled) -->
5. Herdr clipboard-write handling does not apply to Classic sessions. <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> <!-- @manual: In integration, send the same clipboard control sequence to classic and confirm no browser clipboard write occurs. -->
6. `Ctrl+V` or `Cmd+V` pastes retained rejected clipboard text when available; otherwise it reads the browser clipboard during the key gesture and pastes the result into the active terminal. <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (pastes browser clipboard text through xterm on Ctrl+V) -->
7. When fullscreen mouse tracking owns selection, an ordinary desktop drag in the visible Classic Pi primary pane copies nonblank displayed text, preserving hard line breaks but not inserting breaks at soft wraps. <!-- @impl: web-ui/src/lib/terminal-drag-copy.ts::attachTerminalDragCopy --> <!-- @test: web-ui/src/__tests__/lib/terminal-drag-copy.test.ts (Classic fullscreen browser clipboard) --> <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (REQ-TERM-032 AC7: copies a tracked fullscreen drag only on a visible Classic Pi pane (visible=%s)) -->

**Constraints:**

- OSC 52 accepts only the standard `c` selector, valid base64, valid UTF-8 text, and at most 64 KiB decoded content.
- Classic drag-to-copy does not consume Pi mouse input or authorize clipboard writes from terminal output.
- Browser clipboard permission remains authoritative.
- Clipboard read queries and clipboard content are never logged.
- No second clipboard service is installed.

**Priority:** P1

**Dependencies:** [REQ-TERM-019](#req-term-019-terminal-websocket-control-frames-and-protocol-guards)

**Verification:** Automated: [useTerminal.test.ts](../../web-ui/src/__tests__/hooks/useTerminal.test.ts), [osc52.test.ts](../../web-ui/src/__tests__/lib/osc52.test.ts), [terminal-drag-copy.test.ts](../../web-ui/src/__tests__/lib/terminal-drag-copy.test.ts); Manual: [REQ-TERM-032 procedure](../../documentation/lanes/terminal-and-ide.md#req-term-032-manual-qualification)

**Status:** Implemented

---

### REQ-TERM-036: Browser pointer interaction with Herdr

**Intent:** Browser-hosted Herdr controls remain usable with hardware mouse and touch while classic terminal input stays unchanged.

**Applies To:** User

**Acceptance Criteria:**

1. Herdr owns ordinary right-click, with its configured passthrough gesture preserved. <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> <!-- @impl: image/herdr/config.toml::right_click_passthrough_modifier --> <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (leaves contextmenu ownership to Herdr) -->
2. Classic retains Codeflare right-click paste. <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (should read clipboard on right-click when clipboardAccess is enabled) -->
3. Hardware mouse clicks operate the addressed Herdr control. <!-- @impl: web-ui/src/lib/herdr-mouse.ts::attachHerdrMouseInput --> <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> <!-- @test: web-ui/src/__tests__/lib/herdr-mouse.test.ts (encodes physical and synthesized left clicks as SGR terminal input) -->
4. Held-button mouse movement operates the addressed Herdr control. <!-- @impl: web-ui/src/lib/herdr-mouse.ts::attachHerdrMouseInput --> <!-- @test: web-ui/src/__tests__/lib/herdr-mouse.test.ts (encodes held-button movement and ignores movement without an active press) -->
5. Mouse wheels navigate the addressed Herdr control. <!-- @impl: web-ui/src/lib/herdr-mouse.ts::attachHerdrMouseInput --> <!-- @test: web-ui/src/__tests__/lib/herdr-mouse.test.ts (encodes wheel navigation and modifier-aware right clicks) -->
6. With the keyboard closed or open, a stationary touch activates the addressed Herdr control exactly once. <!-- @impl: web-ui/src/lib/touch-gestures.ts::attachSwipeGestures --> <!-- @impl: web-ui/src/lib/herdr-mouse.ts::sendHerdrTap --> <!-- @test: web-ui/src/__tests__/lib/touch-gestures.test.ts (REQ-MOB-020 AC1: forwards one deterministic tap and suppresses compatibility mouse events) --> <!-- @test: web-ui/src/__tests__/lib/herdr-mouse.test.ts (sends a touch tap as one press/release pair at one computed cell) --> <!-- @manual: On Samsung Internet with the keyboard closed and open, tap Pi input and Herdr controls and confirm each activates once. -->
7. With the keyboard closed, vertical touch swipes send proportional wheel steps to Herdr and stop at release. With the keyboard open, a vertical swipe sends one arrow-key sequence. <!-- @impl: web-ui/src/lib/touch-gestures.ts::attachSwipeGestures --> <!-- @test: web-ui/src/__tests__/lib/touch-gestures.test.ts (REQ-MOB-017 AC1-AC2: routes proportional Herdr wheel steps without inertia) -->

**Constraints:**

- Herdr pointer events use terminal-cell SGR reports through the existing terminal transport without a second browser protocol.
- The Herdr adapter does not alter classic mouse, wheel, selection, or paste behavior.

**Priority:** P1

**Dependencies:** [REQ-TERM-019](#req-term-019-terminal-websocket-control-frames-and-protocol-guards), [REQ-MOB-017](#req-mob-017-fullscreen-application-touch-scrolling), [REQ-MOB-020](#req-mob-020-terminal-touch-activation)

**Verification:** Automated: [useTerminal.test.ts](../../web-ui/src/__tests__/hooks/useTerminal.test.ts), [herdr-mouse.test.ts](../../web-ui/src/__tests__/lib/herdr-mouse.test.ts), [touch-gestures.test.ts](../../web-ui/src/__tests__/lib/touch-gestures.test.ts); Manual: [REQ-TERM-036 procedure](../../documentation/lanes/terminal-and-ide.md#req-term-036-manual-qualification)

**Status:** Implemented

---

### REQ-TERM-037: Browser keyboard interaction with Herdr

**Intent:** Browser-hosted Herdr receives its standard prefix without browser chrome consuming it.

**Applies To:** User

**Acceptance Criteria:**

1. In a Herdr session, `Ctrl+B` sends Herdr's canonical control prefix. <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (REQ-TERM-037 AC1-AC2: sends the canonical Herdr prefix and leaves its action key to xterm) -->
2. Herdr continues to own action interpretation after the prefix, including managed Help at `prefix+?` and Settings at `prefix+s`. <!-- @impl: image/herdr/config.toml::keys --> <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (REQ-TERM-037 AC1-AC2: sends the canonical Herdr prefix and leaves its action key to xterm) --> <!-- @manual: Container-image CI validates the managed bindings with the pinned Herdr binary. -->
3. Classic sessions and unrelated modified keys retain existing xterm keyboard handling. <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (REQ-TERM-037 AC3: preserves classic and unrelated modified key handling) -->
4. In a Herdr session, `Ctrl+B` suppresses the browser's conflicting bookmark action. <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (REQ-TERM-037 AC1-AC2: sends the canonical Herdr prefix and leaves its action key to xterm) --> <!-- @manual: REQ-TERM-037 procedure -->

**Constraints:**

- Codeflare forwards only the canonical prefix byte; it does not duplicate Herdr's action map or add a second keyboard protocol.
- Browser-delivered keys are supported; operating-system-reserved combinations remain outside browser control.

**Priority:** P1

**Dependencies:** [REQ-TERM-019](#req-term-019-terminal-websocket-control-frames-and-protocol-guards), [REQ-TERM-006](#req-term-006-herdr-owns-in-session-terminal-topology)

**Verification:** Automated: [useTerminal.test.ts](../../web-ui/src/__tests__/hooks/useTerminal.test.ts); Manual: [REQ-TERM-037 procedure](../../documentation/lanes/terminal-and-ide.md#req-term-037-manual-qualification)

**Status:** Implemented

---

### REQ-TERM-040: Stable Herdr pane scrollback

**Intent:** Keep Pi history visually stable in Herdr by letting Pi own its fullscreen transcript while Codeflare transports every Herdr differential frame intact.

**Applies To:** User

**Acceptance Criteria:**

1. Interactive Pi defaults to Regular when no renderer is saved. An explicit renderer choice remains effective in Herdr and Classic. <!-- @impl: entrypoint.sh::configure_pi_packages_and_review_inventory --> <!-- @impl: image/herdr/codeflare-herdr-terminal::bootstrap --> <!-- @test: host/__tests__/entrypoint-runtime-behavior.test.js (REQ-TERM-040: defaults fresh and upgraded Pi profiles to Regular without replacing an explicit choice) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#req-term-040-manual-qualification -->
2. Complete Herdr screen updates are presented on the standard output schedule and in arrival order. <!-- @impl: web-ui/src/stores/terminal-output.ts::scheduleWrite --> <!-- @test: web-ui/src/__tests__/stores/herdr-output-delivery.test.ts (delivers every complete frame on schedule and in order) -->
3. While Pi output continues, Pi's application-owned fullscreen transcript preserves a user-selected historical viewport without mixed rows or a click-to-repair step. <!-- @manual: On Samsung Internet, scroll above bottom during Pi output and confirm the historical viewport remains stable until explicitly moved. -->

**Constraints:**

- Herdr remains an unmodified release binary.
- Codeflare does not expose Herdr socket paths or pane identifiers to the browser.
- Classic retains its existing main-screen output hold and scroll behavior.

**Priority:** P0

**Dependencies:** [REQ-TERM-008](#req-term-008-write-batching-at-30fps), [REQ-TERM-021](#req-term-021-synchronized-output-frame-atomicity), [REQ-MOB-017](#req-mob-017-fullscreen-application-touch-scrolling)

**Verification:** Automated: [entrypoint-runtime-behavior.test.js](../../host/__tests__/entrypoint-runtime-behavior.test.js), [herdr-launcher.test.js](../../host/__tests__/herdr-launcher.test.js), [herdr-output-delivery.test.ts](../../web-ui/src/__tests__/stores/herdr-output-delivery.test.ts); Manual: [REQ-TERM-040 procedure](../../documentation/lanes/terminal-and-ide.md#req-term-040-manual-qualification)

**Status:** Implemented

---

### REQ-TERM-041: Rejected Herdr clipboard recovery

**Intent:** Recover the latest rejected asynchronous Herdr clipboard write through the next trusted Paste gesture without allowing stale failures to replace newer clipboard state.

**Applies To:** User

**Acceptance Criteria:**

1. The next trusted floating Paste control pastes the latest retained rejected text exactly once into the active terminal. <!-- @impl: web-ui/src/lib/osc52.ts::retainFailedClipboardWrite --> <!-- @impl: web-ui/src/components/FloatingTerminalButtons.tsx::pasteFromClipboard --> <!-- @test: web-ui/src/__tests__/components/FloatingTerminalButtons.test.tsx (REQ-TERM-041: retries a rejected OSC 52 copy during trusted paste and pastes retained text) -->
2. The same trusted Paste control retries writing the latest retained text to the browser clipboard. <!-- @impl: web-ui/src/components/FloatingTerminalButtons.tsx::pasteFromClipboard --> <!-- @test: web-ui/src/__tests__/components/FloatingTerminalButtons.test.tsx (REQ-TERM-041: retries a rejected OSC 52 copy during trusted paste and pastes retained text) -->
3. An older rejected write cannot replace newer retained clipboard state. <!-- @impl: web-ui/src/lib/osc52.ts::retainFailedClipboardWrite --> <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (does not retain an older failed write after a newer write succeeds) -->

**Constraints:**

- Browser clipboard permission remains authoritative.
- Retained clipboard content stays browser-local and is never logged.
- No second clipboard service is installed.

**Priority:** P1

**Dependencies:** [REQ-TERM-032](#req-term-032-herdr-clipboard-compatibility-boundary)

**Verification:** Automated: [FloatingTerminalButtons.test.tsx](../../web-ui/src/__tests__/components/FloatingTerminalButtons.test.tsx), [useTerminal.test.ts](../../web-ui/src/__tests__/hooks/useTerminal.test.ts)

**Status:** Implemented

---

### REQ-TERM-042: Browser terminal link activation

**Intent:** Links detected in terminal output open through one browser-owned path in Classic and Herdr sessions.

**Applies To:** User

**Acceptance Criteria:**

1. A hardware Ctrl-click or Cmd-click on a Herdr link opens it once without sending SGR input, including after same-cell pointer jitter. <!-- @impl: web-ui/src/lib/herdr-mouse.ts::attachHerdrMouseInput --> <!-- @impl: web-ui/src/lib/terminal-link-provider.ts::registerMultiLineLinkProvider --> <!-- @test: web-ui/src/__tests__/lib/herdr-mouse.test.ts (REQ-TERM-042 AC1: opens Ctrl-click and Cmd-click links once without sending terminal input) --> <!-- @test: web-ui/src/__tests__/lib/herdr-mouse.test.ts (REQ-TERM-042 AC1: tolerates same-cell pointer jitter during modified link activation) -->
2. Pointer movement into another terminal cell after a modified Herdr link press cancels activation. <!-- @impl: web-ui/src/lib/herdr-mouse.ts::attachHerdrMouseInput --> <!-- @test: web-ui/src/__tests__/lib/herdr-mouse.test.ts (REQ-TERM-042 AC2: cancels a modified link click after cross-cell movement without leaking mouseup) -->
3. A stationary mobile tap on a Herdr link opens it once. <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (REQ-TERM-042 AC3/AC4: opens a touched link without terminal touch side effects) -->
4. Mobile link activation leaves terminal input, fullscreen history, and keyboard focus unchanged. <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (REQ-TERM-042 AC3/AC4: opens a touched link without terminal touch side effects) -->
5. A modified non-link hardware click continues to send its Herdr SGR press and release. <!-- @impl: web-ui/src/lib/herdr-mouse.ts::attachHerdrMouseInput --> <!-- @test: web-ui/src/__tests__/lib/herdr-mouse.test.ts (REQ-TERM-042 AC5: keeps modified non-link clicks in Herdr) -->
6. Detected plain-text URLs and their clickable ranges exclude unmatched trailing closing parentheses. Following sentence punctuation is excluded only when an opening prose parenthesis disambiguates it from URL content. <!-- @impl: web-ui/src/lib/terminal-url-delimiters.ts::trimTerminalUrlParentheses --> <!-- @impl: web-ui/src/lib/terminal-link-provider.ts::registerMultiLineLinkProvider --> <!-- @impl: web-ui/src/stores/terminal-url-detection.ts::getLastUrlFromBuffer --> <!-- @test: web-ui/src/__tests__/lib/terminal-link-provider.test.ts (REQ-TERM-042 AC6: opens only the URL and excludes unmatched closing cells in %s) --> <!-- @test: web-ui/src/__tests__/lib/terminal-link-provider.test.ts (REQ-TERM-042 AC6: excludes a wrapped closing parenthesis from controller activation) --> <!-- @test: web-ui/src/__tests__/stores/terminal-url-detection.test.ts (REQ-TERM-042 AC6/AC7: classifies parenthesized $url without changing the destination) -->
7. HTTP(S) links hosted at auth.openai.com are offered through the existing auth-link controls regardless of path. <!-- @impl: web-ui/src/lib/constants.ts::ACTIONABLE_URL_PATTERNS --> <!-- @impl: web-ui/src/stores/terminal-url-detection.ts::isActionableUrl --> <!-- @test: web-ui/src/__tests__/stores/terminal-url-detection.test.ts (REQ-TERM-042 AC6/AC7: classifies parenthesized $url without changing the destination) -->

**Notes:** Automated link, pointer and touch tests do not establish physical-browser acceptance; that observation remains separate under [terminal interaction methods](../../documentation/lanes/terminal-and-ide.md).

**Constraints:**

- The existing terminal link provider owns plain-text links.
- Explicit links retain their exact HTTP(S) targets and require confirmation before opening. See [Classic qualification guidance](../../documentation/lanes/terminal-and-ide.md#explicit-terminal-link-qualification).
- Balanced and percent-encoded parentheses remain URL content.
- Existing auth-link classifications and user-gesture requirements remain unchanged; the new hostname match excludes lookalike hosts and userinfo substitutions.

**Priority:** P1

**Dependencies:** [REQ-TERM-036](#req-term-036-browser-pointer-interaction-with-herdr), [REQ-AGENT-013](agents.md#req-agent-013-browser-shim-for-oauth-flows)

**Verification:** Automated: [herdr-mouse.test.ts](../../web-ui/src/__tests__/lib/herdr-mouse.test.ts), [useTerminal.test.ts](../../web-ui/src/__tests__/hooks/useTerminal.test.ts), [terminal-link-provider.test.ts](../../web-ui/src/__tests__/lib/terminal-link-provider.test.ts), [terminal-url-detection.test.ts](../../web-ui/src/__tests__/stores/terminal-url-detection.test.ts); Manual: [Explicit terminal link qualification](../../documentation/lanes/terminal-and-ide.md#explicit-terminal-link-qualification)

**Status:** Implemented

---

## Attention notification compatibility

### REQ-TERM-023: Away-only agent notification delivery

**Intent:** Questionnaire and ordinary agent alerts respect view presence. Goal blocks reach enrolled push devices even while the originating view is focused. Delivery does not wake or extend the container.

**Applies To:** User

**Acceptance Criteria:**

1. Exact reviewed Pi or Claude OSC 777 frames from terminal one create fixed four-field events; malformed, oversized, unknown, near-match, and non-primary-terminal frames create no event and never alter PTY bytes. <!-- @impl: host/src/agent-events.ts::OscAgentEventParser --> <!-- @impl: host/src/session.ts::Session --> <!-- @test: host/__tests__/agent-events.test.js (REQ-TERM-023 AC1 / H1: bounded stream-safe OSC 777 parser) --> <!-- @test: host/__tests__/session-wire-protocol.test.js (REQ-TERM-023 AC1 / REQ-TERM-028 AC1-AC4: Session owns primary-terminal event coordination) -->
2. For away-only events, attached clients submit event-specific dispositions. Initial or granted-client late suppression cancels undelivered fallback and confirmation; cancellation during notification-worker lookup does not prevent the later local display call. <!-- @impl: host/src/agent-events.ts::AgentEventQueue --> <!-- @impl: host/src/terminal-ws.ts::attachTerminalConnectionHandler --> <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> <!-- @test: host/__tests__/agent-events.test.js (lets one active client suppress every device before any display grant) --> <!-- @test: host/__tests__/agent-events.test.js (accepts a late suppress from the granted client and never makes the event drain-eligible) --> <!-- @test: host/__tests__/terminal-agent-events.test.js (cannot use a socket attached to another Session to affect the originating queue) --> <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (REQ-TERM-023 AC2: submits late suppression when presence changes during display) --> <!-- @manual -->
3. For away-only events, when every snapshotted client reports away, the host grants one local display; only the grantee displays and confirms, and absent confirmation enables fallback. <!-- @impl: host/src/agent-events.ts::AgentEventQueue --> <!-- @impl: web-ui/src/lib/agent-notifications.ts::showGrantedAgentEvent --> <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> <!-- @test: host/__tests__/agent-events.test.js (grants exactly one display only after every snapshotted client reports away) --> <!-- @test: web-ui/src/__tests__/lib/agent-notifications.test.ts (REQ-TERM-023 AC3/AC5: granted local display) --> <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (native agent notifications / REQ-TERM-023 AC2/AC3) --> <!-- @manual -->
4. Zero-client and timed-out away-only events enter the authenticated DO drain and remain re-offered while retained, until processed, acknowledged, or expired after 15 minutes. <!-- @impl: host/src/agent-events.ts::AgentEventQueue --> <!-- @impl: host/src/request-router.ts::createRequestHandler --> <!-- @impl: src/container/container-metrics.ts::collectMetrics --> <!-- @test: host/__tests__/agent-events.test.js (REQ-TERM-023 AC2-AC4 / H2-H3: global client coordination) --> <!-- @test: src/__tests__/container-metrics.test.ts (REQ-TERM-023 AC4 / D2-D4: drains, validates, enriches, sends, then ACK-clears on every running tick) --> <!-- @manual -->
5. Every notification contains fixed reason text plus trusted Session identity; terminal or agent prose, names, paths, output, tool data, and arbitrary links never reach display. <!-- @impl: web-ui/src/lib/agent-notifications.ts::showGrantedAgentEvent --> <!-- @impl: src/lib/push-sender.ts::sendAgentEventPushes --> <!-- @test: web-ui/src/__tests__/lib/agent-notifications.test.ts (REQ-TERM-023 AC3/AC5: granted local display) --> <!-- @test: src/__tests__/lib/push-sender.test.ts (sends only the fixed seven-field payload enriched from the DO-owned Session) --> <!-- @test: web-ui/src/__tests__/lib/agent-notification-worker.test.ts (displays the fixed Goal blocked push reason for Pi) --> <!-- @manual -->
6. Notification coordination, polling, delivery, and worker handling never mutate user activity, extend idle time, wake a stopped container, or create notification history. <!-- @impl: host/src/agent-events.ts::AgentEventQueue --> <!-- @impl: src/container/container-metrics.ts::collectMetrics --> <!-- @impl: web-ui/public/agent-notifications-sw.js::push --> <!-- @test: src/__tests__/container-metrics.test.ts (REQ-TERM-023 AC5: a stalled push provider cannot stop metrics or alarm re-arming) --> <!-- @test: src/__tests__/container-metrics.test.ts (D3/D4: delivered notifications preserve parsed activity and cannot extend the idle deadline) --> <!-- @test: web-ui/src/__tests__/lib/agent-notification-worker.test.ts (registers no fetch, cache, or sync handlers) --> <!-- @manual -->
7. Goal-blocked events go directly to the push queue. Presence, input, and reconnecting views cannot suppress them or trigger a duplicate local grant. <!-- @impl: host/src/agent-events.ts::AgentEventQueue --> <!-- @test: host/__tests__/agent-events.test.js (REQ-TERM-023: Goal blocked remains push eligible despite active or reconnecting clients) -->

**Constraints:**

- Queue, drain, and per-user subscription counts are bounded at 16, 8, and 10; overflow drops the oldest event and increments the drop counter.
- At-least-once delivery covers retained events; cancellation, overflow, host loss or container stop may discard them.
- Event maximum age is 15 minutes; provider pickup TTL is one hour.
- Trusted session records determine every display-facing identity and path; terminal bytes do not.
- Client coordination is event-specific and Session-bound.

**Priority:** P1

**Dependencies:** [REQ-TERM-005](#req-term-005-herdr-runtime-and-configured-agent-startup), [REQ-SEC-023](security.md#req-sec-023-agent-notification-capability-boundaries), [REQ-SEC-024](security.md#req-sec-024-agent-notification-delivery-trust-boundaries)

**Verification:** Automated: [agent-events.test.js](../../host/__tests__/agent-events.test.js), [session-wire-protocol.test.js](../../host/__tests__/session-wire-protocol.test.js), [terminal-agent-events.test.js](../../host/__tests__/terminal-agent-events.test.js), [container-metrics.test.ts](../../src/__tests__/container-metrics.test.ts), [push-sender.test.ts](../../src/__tests__/lib/push-sender.test.ts), [useTerminal.test.ts](../../web-ui/src/__tests__/hooks/useTerminal.test.ts), [agent-notifications.test.ts](../../web-ui/src/__tests__/lib/agent-notifications.test.ts), [agent-notification-worker.test.ts](../../web-ui/src/__tests__/lib/agent-notification-worker.test.ts); Manual: [Notification device and deployment acceptance](../../documentation/lanes/security.md#notification-device-and-deployment-acceptance)

**Status:** Implemented

---

### REQ-TERM-028: Notification reconnect reconciliation and cancellation

**Intent:** Reconnecting terminal views reconcile unresolved attention events without treating transport attachment as active presence.

**Applies To:** User

**Acceptance Criteria:**

1. A newly attached client receives unresolved away-only events for the originating Session. Goal blocks stay on the [push path](#req-term-023-away-only-agent-notification-delivery). <!-- @impl: host/src/agent-events.ts::AgentEventQueue --> <!-- @impl: host/src/session.ts::Session --> <!-- @test: host/__tests__/agent-events.test.js (REQ-TERM-028 AC1-AC4 / H4 and queue lifecycle bounds) --> <!-- @test: host/__tests__/session-wire-protocol.test.js (REQ-TERM-023 AC1 / REQ-TERM-028 AC1-AC4: Session owns primary-terminal event coordination) --> <!-- @manual --> <!-- @test: host/__tests__/agent-events.test.js (REQ-TERM-023: Goal blocked remains push eligible despite active or reconnecting clients) -->
2. Attachment without a suppress disposition preserves the event's fallback eligibility. <!-- @impl: host/src/agent-events.ts::AgentEventQueue --> <!-- @test: host/__tests__/agent-events.test.js (reconciles a newly attached away client without discarding unresolved fallback) --> <!-- @manual -->
3. A newly attached client's event-specific suppress disposition cancels local display and undelivered fallback globally. <!-- @impl: host/src/agent-events.ts::AgentEventQueue --> <!-- @impl: host/src/session.ts::Session --> <!-- @test: host/__tests__/agent-events.test.js (lets a newly attached active client suppress an unresolved fallback event) --> <!-- @test: host/__tests__/session-wire-protocol.test.js (a new attachment reconciles the pending event before active presence can suppress it) --> <!-- @manual -->
4. Classified user input cancels pending, eligible, and drained-unacknowledged away-only events. <!-- @impl: host/src/session.ts::Session --> <!-- @impl: host/src/agent-events.ts::AgentEventQueue --> <!-- @test: host/__tests__/agent-events.test.js (classified input cancels pending, eligible, and drained-unacknowledged events) --> <!-- @test: host/__tests__/session-wire-protocol.test.js (classified user input cancels pending and drained-unacknowledged events) --> <!-- @manual -->
5. Vibe uses the same notification delivery queue as Code, without gaining PTY access. <!-- @impl: host/src/pi-web-proxy.ts::createPiWebProxy --> <!-- @impl: host/src/session.ts::attachAttentionClient --> <!-- @test: host/__tests__/session-wire-protocol.test.js (coordinates Vibe attention alongside Code and never grants PTY authority to Vibe) --> <!-- @test: host/__tests__/session-wire-protocol.test.js (REQ-TERM-028 AC5: Host attention WebSocket handles dispositions, not PTY traffic, and refuses stale attachments) -->
6. When Vibe keeps the same ready attachment after a cancelled switch, its attention connection remains available. <!-- @impl: web-ui/src/components/PiWebChat.tsx::PiWebChat --> <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (suppresses events after a cancelled switch and recovers in place after going online) -->
7. For Vibe dialog answer and cancel requests, a confirmed close clears only input alerts pending at dispatch for the same attachment, even if the browser disconnects before receiving the receipt. A stale, incomplete, or unconfirmed receipt, or one for a replaced attachment, clears nothing. <!-- @impl: host/src/pi-web-proxy.ts::createPiWebProxy --> <!-- @test: host/__tests__/session-wire-protocol.test.js (confirmed dialog settlement cannot clear a later or unrelated attention event) --> <!-- @test: scripts/ci/smoke-pi-web-host-handoff.mjs (verifyDialogSettlementTransport) --> <!-- @test: host/__tests__/session-wire-protocol.test.js (REQ-TERM-028 AC7: detached Cancel clears only the input alert captured at dispatch) -->

**Constraints:**

- After browser disconnect, the Host releases admission when the request finishes or at the five-second disconnect deadline, whichever comes first, aborting unfinished upstream work at the deadline even if headers have not arrived. <!-- @impl: host/src/pi-web-proxy.ts::createPiWebProxy --> <!-- @test: scripts/ci/smoke-pi-web-host-handoff.mjs (verifyDialogSettlementTransport) -->
- The normal upstream timeout may end settlement earlier when armed, but during Chat opening the startup signal replaces that timeout. <!-- @impl: host/src/pi-web-proxy.ts::createPiWebProxy -->
- Reconciliation remains event-specific and Session-bound.
- Already copied or provider-accepted delivery remains bounded pickup residue.

**Priority:** P1

**Dependencies:** [REQ-TERM-023](#req-term-023-away-only-agent-notification-delivery), [REQ-SEC-024](security.md#req-sec-024-agent-notification-delivery-trust-boundaries)

**Verification:** Automated: [Session wire protocol](../../host/__tests__/session-wire-protocol.test.js), [Vibe component](../../web-ui/src/__tests__/components/PiWebChat.test.tsx), [Packaged Host handoff](../../scripts/ci/smoke-pi-web-host-handoff.mjs); Manual: [Notification device and deployment acceptance](../../documentation/lanes/security.md#notification-device-and-deployment-acceptance)

**Status:** Implemented

---

### REQ-TERM-025: Per-device notification enrollment

**Intent:** When Push sender configuration exists, one explicit per-device switch owns browser Push enrollment and subscription repair.

**Applies To:** User

**Acceptance Criteria:**

1. One Settings switch per device is the only permission-request path. When needed, permission is requested synchronously in the click handler. An unanswered prompt releases the switch after 60 seconds; a late grant cannot enroll the device. <!-- @impl: web-ui/src/lib/agent-notifications.ts::setAgentNotificationsEnabled --> <!-- @test: web-ui/src/__tests__/lib/agent-notifications.test.ts (requests permission in the click stack and ignores a late grant after timeout) --> <!-- @impl: web-ui/src/components/settings/SessionSection.tsx::SessionSection --> <!-- @test: web-ui/src/__tests__/components/SettingsPanel.test.tsx (Agent notifications / REQ-TERM-025 AC1-AC6) --> <!-- @manual -->
2. Enabling reports on only after re-registering an existing valid subscription with the current application-server key. <!-- @impl: web-ui/src/lib/agent-notifications.ts::setAgentNotificationsEnabled --> <!-- @test: web-ui/src/__tests__/lib/agent-notifications.test.ts (re-registers an existing matching subscription before reporting enrollment on) --> <!-- @test: web-ui/src/__tests__/lib/agent-notifications.test.ts (REQ-TERM-025 AC2: enrollment stays pending until existing capability registration succeeds) --> <!-- @manual -->
3. One gesture repairs stale enrollment through permission, worker activation, subscription and authenticated registration. Inactive registrations cannot block repair; waiting updates preserve active workers. Preparation failure or timeout releases activation listeners and allows retry without late enrollment. <!-- @impl: web-ui/src/lib/agent-notifications.ts::waitForPreparation --> <!-- @test: web-ui/src/__tests__/lib/agent-notifications.test.ts (releases stalled %s without late enrollment and allows retry) --> <!-- @impl: web-ui/src/lib/agent-notifications.ts::setAgentNotificationsEnabled --> <!-- @impl: web-ui/src/lib/agent-notifications.ts::readyNotificationWorker --> <!-- @test: web-ui/src/__tests__/lib/agent-notifications.test.ts (enables in one gesture: permission, public config, subscribe, then authenticated save) --> <!-- @test: web-ui/src/__tests__/lib/agent-notifications.test.ts (replaces an existing subscription whose application server key cannot match current config) --> <!-- @test: web-ui/src/__tests__/lib/agent-notifications.test.ts (REQ-TERM-025 AC3: worker readiness precedes subscription and registration precedes on) --> <!-- @test: web-ui/src/__tests__/lib/agent-notifications.test.ts (REQ-TERM-025 AC3: native registration repair and activation) --> <!-- @manual -->
4. Disabling deletes the server registration before unsubscribing locally. A lookup timeout retains enrollment and allows retry. <!-- @test: web-ui/src/__tests__/lib/agent-notifications.test.ts (retains enrollment after stalled disable %s and allows retry) --> <!-- @impl: web-ui/src/lib/agent-notifications.ts::setAgentNotificationsEnabled --> <!-- @test: web-ui/src/__tests__/lib/agent-notifications.test.ts (disables by deleting server capability then unsubscribing locally) --> <!-- @test: web-ui/src/__tests__/lib/agent-notifications.test.ts (REQ-TERM-025 AC4: pending or failed server deletion retains the local subscription) --> <!-- @manual -->
5. Denied permission reads denied, while granted permission without a valid subscription reads off. Late passive reads can confirm enrollment unless superseded by a toggle. <!-- @impl: web-ui/src/components/SettingsPanel.tsx::SettingsPanel --> <!-- @test: web-ui/src/__tests__/components/SettingsPanel.test.tsx (keeps a successful enable when an earlier passive read resolves off) --> <!-- @test: web-ui/src/__tests__/lib/agent-notifications.test.ts (reconciles a late passive %s on an enrolled device without writing) --> <!-- @impl: web-ui/src/lib/agent-notifications.ts::agentNotificationsEnabled --> <!-- @test: web-ui/src/__tests__/lib/agent-notifications.test.ts (reads on only when permission is granted and a valid subscription exists) --> <!-- @test: web-ui/src/__tests__/lib/agent-notifications.test.ts (does not subscribe or save after permission denial) --> <!-- @manual -->
6. Settings omits the notification control when the authenticated sender-config route reports that notification delivery is not configured. <!-- @impl: web-ui/src/components/SettingsPanel.tsx::SettingsPanel --> <!-- @impl: web-ui/src/components/settings/SessionSection.tsx::SessionSection --> <!-- @test: web-ui/src/__tests__/components/SettingsPanel.test.tsx (Agent notifications / REQ-TERM-025 AC1-AC6) --> <!-- @manual -->
7. Only successful enrollment or removal changes the Settings switch value. <!-- @impl: web-ui/src/components/SettingsPanel.tsx::SettingsPanel --> <!-- @test: web-ui/src/__tests__/components/SettingsPanel.test.tsx (reports pending enable, ignores duplicates, and waits for success before switching on) --> <!-- @test: web-ui/src/__tests__/components/SettingsPanel.test.tsx (retains enrollment after %s disable, then allows retry) --> <!-- @manual -->

**Constraints:**

- Browser permission is per origin and browser profile.
- Codeflare stores only the vendor Push subscription.
- Worker and subscription lookups each allow ten seconds on either explicit toggle; sender configuration, worker registration and activation each have that deadline only during enable.
- Preparation deadlines never race native subscription creation, unsubscribe or authenticated writes.
- [REQ-TERM-047](#req-term-047-notification-settings-feedback-and-retry) owns pending feedback, duplicate admission and retry guidance.

**Priority:** P1

**Dependencies:** [REQ-TERM-023](#req-term-023-away-only-agent-notification-delivery), [REQ-SEC-023](security.md#req-sec-023-agent-notification-capability-boundaries)

**Verification:** Automated: [agent-notifications.test.ts](../../web-ui/src/__tests__/lib/agent-notifications.test.ts), [SettingsPanel.test.tsx](../../web-ui/src/__tests__/components/SettingsPanel.test.tsx); Manual: [Notification device and deployment acceptance](../../documentation/lanes/security.md#notification-device-and-deployment-acceptance)

**Status:** Implemented

---

### REQ-TERM-027: Service-worker notification display and navigation

**Intent:** Browser Push displays only fixed valid notifications and opens only the originating canonical session.

**Applies To:** User

**Acceptance Criteria:**

1. Invalid, unknown, or unsafe notification payloads produce no display, including unknown versions and absolute or noncanonical session paths. <!-- @impl: web-ui/public/agent-notifications-sw.js::parsePushPayload --> <!-- @test: web-ui/src/__tests__/lib/agent-notification-worker.test.ts (REQ-TERM-027 AC1-AC2 / REQ-SEC-024 AC4: agent notification service worker push) --> <!-- @manual -->
2. Receiving the same identifiable event again visibly presents the notification again. <!-- @impl: web-ui/public/agent-notifications-sw.js::push --> <!-- @test: web-ui/src/__tests__/lib/agent-notification-worker.test.ts (REQ-TERM-027 AC1-AC2 / REQ-SEC-024 AC4: agent notification service worker push) --> <!-- @manual -->
3. Notification clicks select only a loaded user-owned session at its canonical same-origin path; noncanonical or cross-origin click targets never navigate. <!-- @impl: web-ui/src/lib/session-path.ts::parseSessionPath --> <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @impl: web-ui/public/agent-notifications-sw.js::notificationclick --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (REQ-TERM-027 AC3: canonical session deep links) --> <!-- @test: web-ui/src/__tests__/lib/agent-notification-worker.test.ts (REQ-TERM-027 AC3: canonical notification click navigation) --> <!-- @manual -->

**Constraints:**

- Push display is best effort.
- The service worker adds no fetch, cache, or sync handler.
- Only an explicit same-origin notification click follows normal authenticated navigation.

**Priority:** P1

**Dependencies:** [REQ-TERM-023](#req-term-023-away-only-agent-notification-delivery), [REQ-TERM-025](#req-term-025-per-device-notification-enrollment), [REQ-SEC-024](security.md#req-sec-024-agent-notification-delivery-trust-boundaries)

**Verification:** Automated: [agent-notification-worker.test.ts](../../web-ui/src/__tests__/lib/agent-notification-worker.test.ts), [Layout.test.tsx](../../web-ui/src/__tests__/components/Layout.test.tsx); Manual: [Notification device and deployment acceptance](../../documentation/lanes/security.md#notification-device-and-deployment-acceptance)

**Status:** Implemented

---

<a id="req-term-024-native-agent-terminal-notification-producers"></a>
### REQ-TERM-024: Pi native terminal notification producer

**Intent:** Pi produces fixed attention signals for validated questions and blocked Goals, without inferring completion.

**Applies To:** User

**Acceptance Criteria:**

1. Pi emits one fixed `input-required` signal for the validated ask-user event and ignores question content. <!-- @impl: preseed/agents/pi/extensions/native-notifications.ts::nativeNotifications --> <!-- @test: src/__tests__/lib/pi-native-notifications.test.ts (REQ-TERM-024 AC1: emits one fixed input-required frame without question content) -->
2. One foreground run emits at most one input-required signal. <!-- @impl: preseed/agents/pi/extensions/native-notifications.ts::nativeNotifications --> <!-- @test: src/__tests__/lib/pi-native-notifications.test.ts (emits at most one needs-input event per foreground run) -->
3. Unmanaged RPC registers no notification behavior and does not write notification bytes. <!-- @impl: preseed/agents/pi/extensions/native-notifications.ts::nativeNotifications --> <!-- @test: src/__tests__/lib/pi-native-notifications.test.ts (REQ-TERM-024 AC3: registers nothing and writes no bytes in RPC mode) -->
4. The fifth stalled automatic Goal reminder emits one fixed Goal blocked attention signal when the transition commits. The signal has no Goal content. <!-- @impl: scripts/patch-pi-goal-review-control.mjs::patchGoalBlockedAttention --> <!-- @impl: preseed/agents/pi/extensions/native-notifications.ts::nativeNotifications --> <!-- @test: host/__tests__/pi-goal-review-control-patch.test.js (Goal review pause never aborts the caller and settings rollback does not publish or abort a blocked goal) --> <!-- @test: host/__tests__/pi-goal-review-control-patch.test.js (REQ-AGENT-111/129/178: fifth paraphrased stalled automatic run blocks, cancels queued work and releases workflow) --> <!-- @test: src/__tests__/lib/pi-native-notifications.test.ts (emits the fixed Goal blocked frame without using the event payload) -->
5. Managed Vibe sends fixed attention kinds for its current writable conversation over private Host ingress without writing RPC stdout. <!-- @impl: preseed/agents/pi/extensions/native-notifications.ts::nativeNotifications --> <!-- @impl: host/src/pi-web-attention-ingress.ts::listenForPiWebAttention --> <!-- @test: host/__tests__/pi-web-attention-ingress.test.js (Vibe attention admits fixed signals only for the current writable conversation) --> <!-- @test: src/__tests__/lib/pi-native-notifications.test.ts (sends fixed Vibe signals for the current conversation without writing RPC stdout) -->

**Notes:** Herdr completion authority is documented at [Herdr attention and completion](../../documentation/lanes/terminal-and-ide.md#herdr-attention-and-completion). Deployed interactive-run verification remains separate from the extension tests.

**Constraints:** Prompts, model output, tool data, commands, file content, and credentials never enter producer payloads.

**Priority:** P1

**Dependencies:** [REQ-TERM-005](#req-term-005-herdr-runtime-and-configured-agent-startup), [REQ-TERM-023](#req-term-023-away-only-agent-notification-delivery)

**Verification:** Automated: [Pi producers](../../src/__tests__/lib/pi-native-notifications.test.ts), [Goal runtime](../../host/__tests__/pi-goal-review-control-patch.test.js), [Vibe ingress](../../host/__tests__/pi-web-attention-ingress.test.js)

**Status:** Implemented

---

### REQ-TERM-029: Herdr status-gated terminal completion

**Intent:** Completion notifications must follow Herdr's semantic agent status after a sustained idle period, not inferred Pi lifecycle timing.

**Applies To:** User

**Acceptance Criteria:**

1. After at least one tracked Pi or Claude pane is `working`, all tracked panes becoming `idle` or `done` starts one ten-minute completion timer. <!-- @impl: host/src/herdr-agent-status.ts::HerdrCompletionDelay --> <!-- @impl: host/src/herdr-agent-status.ts::HerdrAgentStatusMonitor --> <!-- @test: host/__tests__/herdr-agent-status.test.js (subscribes to every Herdr agent and waits until all panes are ready) -->
2. Changes between `idle` and `done` while every tracked pane remains ready preserve the existing timer. <!-- @impl: host/src/herdr-agent-status.ts::HerdrCompletionDelay --> <!-- @test: host/__tests__/herdr-agent-status.test.js (starts ten minutes at working→idle/done and preserves idle↔done) -->
3. Any tracked pane entering `working` cancels the timer; all panes must become ready again to receive a fresh ten minutes. <!-- @impl: host/src/herdr-agent-status.ts::HerdrCompletionDelay --> <!-- @impl: host/src/herdr-agent-status.ts::HerdrAgentStatusMonitor --> <!-- @test: host/__tests__/herdr-agent-status.test.js (cancels on working snapshots and requires a fresh ten idle minutes) --> <!-- @test: host/__tests__/herdr-agent-status.test.js (subscribes to every Herdr agent and waits until all panes are ready) -->
4. Timer expiry emits `task-completed` only while every tracked pane remains `idle` or `done`. <!-- @impl: host/src/herdr-agent-status.ts::HerdrCompletionDelay --> <!-- @impl: host/src/herdr-agent-status.ts::HerdrAgentStatusMonitor --> <!-- @test: host/__tests__/herdr-agent-status.test.js (subscribes to every Herdr agent and waits until all panes are ready) -->
5. An initial all-ready snapshot never starts completion timing. <!-- @impl: host/src/herdr-agent-status.ts::HerdrCompletionDelay --> <!-- @test: host/__tests__/herdr-agent-status.test.js (does not notify from an initial idle snapshot or while blocked/unknown) -->
6. A snapshot with no recognized Pi or Claude panes never starts completion timing. <!-- @impl: host/src/herdr-agent-status.ts::HerdrAgentStatusMonitor --> <!-- @test: host/__tests__/herdr-agent-status.test.js (does not notify when the snapshot has no recognized agents) -->
7. Completion timing does not run while any tracked pane is `blocked` or `unknown`. <!-- @impl: host/src/herdr-agent-status.ts::HerdrCompletionDelay --> <!-- @impl: host/src/herdr-agent-status.ts::HerdrAgentStatusMonitor --> <!-- @test: host/__tests__/herdr-agent-status.test.js (preserves observed work through blocked and unknown until ready) -->

**Constraints:**

- The ten-minute timer runs only in the container host and does not extend user activity or container lifetime.
- Validated input-required signals remain immediate under [REQ-TERM-024](#req-term-024-pi-native-terminal-notification-producer).
- Classic mode has no completion producer under [REQ-TERM-024](#req-term-024-pi-native-terminal-notification-producer).

**Priority:** P1

**Dependencies:** [REQ-TERM-005](#req-term-005-herdr-runtime-and-configured-agent-startup), [REQ-TERM-023](#req-term-023-away-only-agent-notification-delivery), [REQ-TERM-024](#req-term-024-pi-native-terminal-notification-producer)

**Verification:** Automated: [herdr-agent-status.test.js](../../host/__tests__/herdr-agent-status.test.js)

**Status:** Implemented

---

### REQ-TERM-038: Herdr semantic status owns completion readiness

**Intent:** Codeflare must consume the same semantic status that Herdr renders instead of reconstructing foreground and background activity.

**Applies To:** System

**Acceptance Criteria:**

1. Herdr mode snapshots valid recognized Pi or Claude pane rows across tabs and splits; malformed recognized-agent rows can be omitted. <!-- @impl: host/src/herdr-agent-status.ts::HerdrAgentStatusMonitor --> <!-- @test: host/__tests__/herdr-agent-status.test.js (subscribes to every Herdr agent and waits until all panes are ready) -->
2. The host subscribes to each pane's public `pane.agent_status_changed` event. <!-- @impl: host/src/herdr-agent-status.ts::HerdrAgentStatusMonitor --> <!-- @test: host/__tests__/herdr-agent-status.test.js (subscribes to every Herdr agent and waits until all panes are ready) -->
3. The initial aggregate status establishes a baseline and never produces completion by itself. <!-- @impl: host/src/herdr-agent-status.ts::HerdrCompletionDelay --> <!-- @impl: host/src/herdr-agent-status.ts::HerdrAgentStatusMonitor --> <!-- @test: host/__tests__/herdr-agent-status.test.js (does not notify from an initial idle snapshot or while blocked/unknown) -->
4. Any `working` pane cancels queued completion events without cancelling input-required events. <!-- @impl: host/src/herdr-agent-status.ts::HerdrCompletionDelay --> <!-- @impl: host/src/herdr-agent-status.ts::HerdrAgentStatusMonitor --> <!-- @impl: host/src/session.ts::Session --> <!-- @impl: host/src/agent-events.ts::AgentEventQueue --> <!-- @test: host/__tests__/herdr-agent-status.test.js (subscribes to every Herdr agent and waits until all panes are ready) --> <!-- @test: host/__tests__/agent-events.test.js (working status cancels queued completion without cancelling needs-input) -->
5. After a bounded snapshot failure, tracked-pane lifecycle event, malformed status event or invalid frame shape (null, array or primitive), or disconnect, the host reconnects and snapshots status authority before producing completion. <!-- @impl: host/src/herdr-agent-status.ts::HerdrAgentStatusMonitor --> <!-- @test: host/__tests__/herdr-agent-status.test.js (reconnects after a bounded unanswered snapshot) --> <!-- @test: host/__tests__/herdr-agent-status.test.js (resnapshots after tracked-pane lifecycle events) --> <!-- @test: host/__tests__/herdr-agent-status.test.js (reconnects after a malformed subscribed status event or disconnect) --> <!-- @test: host/__tests__/herdr-agent-status.test.js (REQ-TERM-038 AC5: reconnects on null and non-object frames without throwing or completing) -->

**Constraints:**

- Herdr remains an unmodified pinned binary; only its packaged public socket schema is consumed.
- Malformed outer frames, oversized, unavailable or interrupted API streams fail closed and reconnect. A valid snapshot envelope may omit malformed recognized-agent rows and initialize aggregation from its remaining rows.
- Browser messages never expose the Herdr socket path or pane identifier.

**Priority:** P1

**Dependencies:** [REQ-TERM-029](#req-term-029-herdr-status-gated-terminal-completion), [REQ-OPS-055](operations.md#req-ops-055-herdr-release-integration)

**Verification:** Automated: [herdr-agent-status.test.js](../../host/__tests__/herdr-agent-status.test.js), [agent-events.test.js](../../host/__tests__/agent-events.test.js)

**Status:** Implemented

---

### REQ-TERM-039: Herdr completion delivery is readiness-oriented

**Intent:** Eligible Herdr completion uses fixed copy that reflects configured-agent readiness.

**Applies To:** User

**Acceptance Criteria:**

1. An eligible delayed Herdr completion becomes available to normal notification delivery. <!-- @impl: host/src/herdr-agent-status.ts::HerdrAgentStatusMonitor --> <!-- @impl: host/src/herdr-agent-status.ts::createHerdrAgentStatusCallbacks --> <!-- @impl: host/src/server.ts::herdrAgentStatusMonitor.start --> <!-- @test: host/__tests__/herdr-agent-status.test.js (routes Herdr completion to primary session notification delivery) -->
2. Local display labels Pi completion `Ready for input`. <!-- @impl: web-ui/src/lib/agent-notifications.ts::showGrantedAgentEvent --> <!-- @test: web-ui/src/__tests__/lib/agent-notifications.test.ts (REQ-TERM-039 AC2: labels local Pi completion as ready for input) -->
3. Push display labels Pi completion `Ready for input`. <!-- @impl: web-ui/public/agent-notifications-sw.js::push --> <!-- @test: web-ui/src/__tests__/lib/agent-notification-worker.test.ts (REQ-TERM-039 AC3: labels Pi Push completion as ready for input) -->
4. Local display retains `Task completed` for Claude completion. <!-- @impl: web-ui/src/lib/agent-notifications.ts::showGrantedAgentEvent --> <!-- @test: web-ui/src/__tests__/lib/agent-notifications.test.ts (REQ-TERM-039 AC4: keeps local Claude completion copy task-oriented) -->
5. Push display retains `Task completed` for Claude completion. <!-- @impl: web-ui/public/agent-notifications-sw.js::push --> <!-- @test: web-ui/src/__tests__/lib/agent-notification-worker.test.ts (REQ-TERM-039 AC5: keeps Claude Push completion copy task-oriented) -->

**Notes:** Deployed browser verification remains separate from automated status transport and local/Push display tests; [Terminal & IDE](../../documentation/lanes/terminal-and-ide.md) owns those observations.

**Constraints:** Display reason text remains fixed and excludes provider, task, and tool content.

**Priority:** P1

**Dependencies:** [REQ-TERM-023](#req-term-023-away-only-agent-notification-delivery), [REQ-TERM-031](#req-term-031-herdr-notification-compatibility-boundary), [REQ-TERM-038](#req-term-038-herdr-semantic-status-owns-completion-readiness)

**Verification:** Automated: [herdr-agent-status.test.js](../../host/__tests__/herdr-agent-status.test.js), [agent-notifications.test.ts](../../web-ui/src/__tests__/lib/agent-notifications.test.ts), [agent-notification-worker.test.ts](../../web-ui/src/__tests__/lib/agent-notification-worker.test.ts)

**Status:** Implemented

---

### REQ-TERM-047: Notification Settings feedback and retry

**Intent:** Users can distinguish pending enrollment, recoverable failure and unsupported or blocked device states without submitting duplicate changes.

**Applies To:** User

**Acceptance Criteria:**

1. Pending notification enable or disable is visibly and accessibly indicated. <!-- @impl: web-ui/src/components/settings/SessionSection.tsx::SessionSection --> <!-- @test: web-ui/src/__tests__/components/SettingsPanel.test.tsx (reports pending enable, ignores duplicates, and waits for success before switching on) --> <!-- @test: web-ui/src/__tests__/components/SettingsPanel.test.tsx (retains enrollment after %s disable, then allows retry) -->
2. Pending enrollment or removal ignores repeated gestures. <!-- @impl: web-ui/src/components/SettingsPanel.tsx::SettingsPanel --> <!-- @test: web-ui/src/__tests__/components/SettingsPanel.test.tsx (reports pending enable, ignores duplicates, and waits for success before switching on) -->
3. Enrollment and removal failures allow retry without exposing raw errors or presenting activation or server failures as unsupported browsers. <!-- @impl: web-ui/src/components/SettingsPanel.tsx::SettingsPanel --> <!-- @test: web-ui/src/__tests__/components/SettingsPanel.test.tsx (allows retry after %s without blaming browser support or leaking errors) --> <!-- @test: web-ui/src/__tests__/components/SettingsPanel.test.tsx (retains enrollment after %s disable, then allows retry) -->
4. Settings retains denied-permission guidance and iOS Home Screen installation guidance where applicable. <!-- @impl: web-ui/src/components/settings/SessionSection.tsx::SessionSection --> <!-- @test: web-ui/src/__tests__/components/SettingsPanel.test.tsx (marks unavailable iOS browser tabs with Home Screen install guidance) --> <!-- @test: web-ui/src/__tests__/components/SettingsPanel.test.tsx (keeps the switch off after denial and does not report successful enrollment) --> <!-- @manual -->

**Constraints:** Feedback grants no enrollment authority; the switch value follows [REQ-TERM-025](#req-term-025-per-device-notification-enrollment) AC7.

**Priority:** P1

**Dependencies:** [REQ-TERM-025](#req-term-025-per-device-notification-enrollment)

**Verification:** Automated: [SettingsPanel.test.tsx](../../web-ui/src/__tests__/components/SettingsPanel.test.tsx); Manual: [Notification device and deployment acceptance](../../documentation/lanes/security.md#notification-device-and-deployment-acceptance)

**Status:** Implemented

---

### REQ-TERM-026: Claude native terminal notification producer

**Intent:** Claude contributes only its exact native permission signal without Codeflare focus synthesis or text inference.

**Applies To:** User

**Acceptance Criteria:**

1. Standard and Pro retain Claude's native permission notifications; Classic adds no competing producer, while Herdr uses the fixed ingress in [REQ-TERM-031](#req-term-031-herdr-notification-compatibility-boundary). <!-- @impl: entrypoint.sh::SETTINGS_CONFIG --> <!-- @test: host/__tests__/entrypoint-hooks-merge.test.js (REQ-TERM-026 AC1: Claude keeps native Ghostty notifications and adds only the fixed Herdr permission hook) --> <!-- @manual -->
2. Only the exact reviewed Claude permission frame maps to `input-required`; every other Claude or near-match frame emits nothing. <!-- @impl: host/src/agent-events.ts::AGENT_EVENT_FRAMES --> <!-- @impl: host/src/agent-events.ts::OscAgentEventParser --> <!-- @test: host/__tests__/agent-events.test.js (REQ-TERM-026 AC2: maps only reviewed Pi and Claude frames and ignores every near-match) --> <!-- @manual -->
3. Claude notification handling preserves focus-in and focus-out bytes and never synthesizes focus-out on detach. <!-- @impl: host/src/session.ts::stripTerminalResponses --> <!-- @test: host/__tests__/session-wire-protocol.test.js (REQ-TERM-026 AC3: Claude notification focus independence) --> <!-- @manual -->

**Constraints:**

- The official Claude IDE extension remains checksum-pinned and unmodified.
- Unsupported producer kinds remain disabled rather than inferred from text.

**Priority:** P1

**Dependencies:** [REQ-TERM-005](#req-term-005-herdr-runtime-and-configured-agent-startup), [REQ-TERM-023](#req-term-023-away-only-agent-notification-delivery), [REQ-TERM-031](#req-term-031-herdr-notification-compatibility-boundary)

**Verification:** Manual: [Notification device and deployment acceptance](../../documentation/lanes/security.md#notification-device-and-deployment-acceptance)

**Status:** Implemented

---

## Device-local lifecycle presentation

### REQ-TERM-045: Local terminal presence presents ACTIVE or IDLE

**Intent:** Dashboard and switcher cards describe this device's connection to the current session surface without changing shared lifecycle or workspace ownership.

**Applies To:** User

**Acceptance Criteria:**

1. Running Terminal cards show green ACTIVE with an accessible label for a connected Classic active tab or Herdr terminal `1` regardless of card selection, or a visible Pi Web conversation connected for this session and generation. <!-- @impl: web-ui/src/components/Layout.tsx::presenceSource --> <!-- @impl: web-ui/src/components/PiWebChat.tsx::StockChatFrame --> <!-- @impl: web-ui/src/lib/session-presence.ts::terminalIdForSession --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (REQ-TERM-045 AC1: MultiView reports each visible Chat connection independently) --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (REQ-TERM-045 AC1/AC2: only the selected open Chat and current generation can supply live presence) --> <!-- @test: web-ui/src/__tests__/components/SessionStatCard.test.tsx (REQ-TERM-045 AC1: a connected %s session stays green without card selection) --> <!-- @test: web-ui/src/__tests__/components/SessionStatCard.test.tsx (REQ-TERM-045 AC1: effective Code uses its socket despite a saved Chat choice) --> <!-- @impl: web-ui/src/components/SessionStatCard.tsx::SessionStatCard --> <!-- @impl: web-ui/src/lib/session-presentation.ts::terminalPresentation --> <!-- @test: web-ui/src/__tests__/components/SessionStatCard.test.tsx (shows green dot when running and WS connected) --> <!-- @test: web-ui/src/__tests__/components/SessionStatCard.test.tsx (uses the terminal lifecycle label for the status dot) --> <!-- @test: web-ui/src/__tests__/components/SessionStatCard.test.tsx (REQ-TERM-045 AC1/AC2: uses active classic tab %s rather than hidden terminal 1) --> <!-- @test: web-ui/src/__tests__/components/SessionStatCard.test.tsx (REQ-TERM-045 AC1: Herdr presence still uses its single terminal) -->
2. Without that connection, `running` renders blue IDLE. A hidden Classic tab, a terminal socket on a Chat surface, or a parked, preloading, stale or disconnected Chat cannot supply ACTIVE. <!-- @impl: web-ui/src/components/Layout.tsx::presenceSource --> <!-- @impl: web-ui/src/components/PiWebChat.tsx::StockChatFrame --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (REQ-TERM-045 AC1/AC2: only the selected open Chat and current generation can supply live presence) --> <!-- @test: web-ui/src/__tests__/components/SessionStatCard.test.tsx (REQ-TERM-045 AC2: a selected Chat cannot borrow a connected terminal) --> <!-- @impl: web-ui/src/components/SessionStatCard.tsx::SessionStatCard --> <!-- @impl: web-ui/src/lib/session-presentation.ts::terminalPresentation --> <!-- @test: web-ui/src/__tests__/components/SessionStatCard.test.tsx (shows blue IDLE dot when running but this device has no terminal socket) --> <!-- @test: web-ui/src/__tests__/components/workspace-lifecycle.test.tsx (expires the rendered idle timer without inventing stopped lifecycle) --> <!-- @test: web-ui/src/__tests__/components/SessionStatCard.test.tsx (REQ-TERM-045 AC1/AC2: uses active classic tab %s rather than hidden terminal 1) -->
3. ACTIVE and IDLE are never persisted or inferred for another device; devices may differ while agreeing on backend lifecycle. <!-- @impl: web-ui/src/components/SessionStatCard.tsx::SessionStatCard --> <!-- @impl: web-ui/src/stores/terminal.ts::terminalStore --> <!-- @test: web-ui/src/__tests__/components/workspace-lifecycle.test.tsx (REQ-TERM-045 AC3: local ACTIVE/IDLE never changes persisted workspace or shared lifecycle) -->
4. Terminal cards show amber for initialization, starting, unreachable and stopping, gray for stopped and red for errors, with matching accessible labels. <!-- @impl: web-ui/src/lib/session-presentation.ts::sessionCardIndicator --> <!-- @test: web-ui/src/__tests__/components/SessionStatCard.test.tsx (REQ-TERM-045 AC4: renders %s as %s with %s variant) --> <!-- @impl: web-ui/src/components/SessionStatCard.tsx::SessionStatCard --> <!-- @impl: web-ui/src/lib/session-presentation.ts::terminalPresentation --> <!-- @test: web-ui/src/__tests__/components/workspace-lifecycle.test.tsx (retains rendered UNREACHABLE through a failed read and rejects old stop evidence before recovery) -->
5. During `unreachable`, terminal objects, tabs and tiling remain mounted with bounded-jitter retries. Reattachment resets local buffer/scrollback, restores the authoritative host snapshot and returns to the live bottom; prior selection and viewport position are not retained. <!-- @impl: web-ui/src/stores/terminal.ts::connect --> <!-- @impl: web-ui/src/stores/terminal-workspace.ts::terminalWorkspaceStore --> <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @test: web-ui/src/__tests__/components/TerminalArea.test.tsx (REQ-SESSION-012 AC3 / TERM-045 AC5: retains the same rendered panes through unreachable and recovery) --> <!-- @manual: Terminal snapshot restoration acceptance -->
6. Client countdown expiry cannot declare stopped or dispose terminal/workspace state. Disposal requires newer authoritative `stopping`/`stopped` or successful deletion evidence. <!-- @impl: web-ui/src/components/SessionStatCard.tsx::SessionStatCard --> <!-- @impl: web-ui/src/stores/session.ts::sessionStore --> <!-- @test: web-ui/src/__tests__/components/workspace-lifecycle.test.tsx (expires the rendered idle timer without inventing stopped lifecycle) -->
7. Status-read failure retains the last accepted ordered view and mounted terminal workspace. <!-- @impl: web-ui/src/stores/session.ts::sessionStore --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (REQ-SESSION-010/012/029: failed status reads retain workspace authority and expose unavailable until recovery) -->

**Notes:** Component/store tests qualify local persistence and ordered workspace ownership; [snapshot acceptance](../../documentation/lanes/terminal-and-ide.md#terminal-snapshot-restoration-acceptance) separately observes the actual host/browser restoration boundary.

**Constraints:**

- Classified input and idle timeout do not use ACTIVE/IDLE or socket presence as activity evidence.
- No separate recovery-countdown display is required.
- The Dashboard notice follows [REQ-SESSION-029](session-lifecycle.md#req-session-029-ordered-client-state-retains-last-good-authority) AC4; no additional active-terminal notice is required.

**Priority:** P0

**Dependencies:** [REQ-SESSION-010](session-lifecycle.md#req-session-010-session-lifecycle-is-observable-from-one-d1-projection), [REQ-SESSION-012](session-lifecycle.md#req-session-012-transport-retry-never-invents-lifecycle-state)

**Verification:** Automated: [Layout.test.tsx](../../web-ui/src/__tests__/components/Layout.test.tsx), [SessionStatCard.test.tsx](../../web-ui/src/__tests__/components/SessionStatCard.test.tsx), [workspace-lifecycle.test.tsx](../../web-ui/src/__tests__/components/workspace-lifecycle.test.tsx), [TerminalArea.test.tsx](../../web-ui/src/__tests__/components/TerminalArea.test.tsx), [session.test.ts](../../web-ui/src/__tests__/stores/session.test.ts), [terminal.test.ts](../../web-ui/src/__tests__/stores/terminal.test.ts); Manual: [Terminal snapshot restoration acceptance](../../documentation/lanes/terminal-and-ide.md#terminal-snapshot-restoration-acceptance)

**Status:** Implemented

---

<a id="mobile-terminal"></a>
## Mobile viewport, focus and input compatibility

### REQ-MOB-001: Terminal fully usable on mobile devices

**Intent:** The terminal must be fully functional on phones and tablets, providing a usable coding experience without requiring a desktop browser.

**Applies To:** User

**Acceptance Criteria:**

1. The terminal renders correctly on mobile viewports (phones and tablets). <!-- @impl: web-ui/src/lib/mobile.ts::isMobile --> <!-- @manual: Open the deployed terminal at phone and tablet viewport widths and confirm xterm renders without clipping or overflow. -->
2. Text input, command execution, and output display work identically to desktop except where touch interaction necessarily differs. <!-- @manual -->
3. On the deployed worker, a user can open a terminal, enter and execute a command, observe its output, and navigate scrollback at supported phone and tablet viewport widths. <!-- @manual: On the deployed worker at supported phone and tablet viewport widths, open a terminal, execute a command that emits multiple screens of output, confirm the output renders, and navigate its scrollback. -->
4. Terminal dimensions are recalculated on every viewport change (virtual keyboard open/close, orientation change, resize), keeping the layout free of visual corruption. <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (REQ-MOB-021 AC2: fits the visible container after keyboard geometry changes) --> <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (REQ-MOB-010 AC1/AC2: fits after viewport resizing once keyboard refit finishes) -->
5. The terminal layout recalculation is skipped when the terminal container has no visible height, preventing row calculation corruption on inactive terminals. <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (REQ-MOB-001 AC5: skips the keyboard refit (no fit, no PTY resize) when the container has zero visible height) --> <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (REQ-MOB-001 AC5: skips the deferred font-ready refit when the container has zero visible height) -->
6. Floating page controls move normal scrollback relative to the active terminal buffer, not the browser scroll position. <!-- @impl: web-ui/src/components/FloatingTerminalButtons.tsx::FloatingTerminalButtons --> <!-- @test: web-ui/src/__tests__/components/FloatingTerminalButtons.test.tsx (REQ-MOB-001 AC6: navigates normal-buffer pages through the buffer scroll pipeline) -->
7. Floating page controls send PageUp/PageDown input to navigate alternate-screen application history. <!-- @impl: web-ui/src/components/FloatingTerminalButtons.tsx::FloatingTerminalButtons --> <!-- @test: web-ui/src/__tests__/components/FloatingTerminalButtons.test.tsx (REQ-MOB-001 AC7: sends PageUp and PageDown to an alternate-screen application) -->

**Constraints:**

- Mobile-specific code paths activate only on touch devices.
- Browser events drive keyboard geometry. Initial layout may use bounded frame retries and geometry changes may schedule debounced refits; continuous keyboard-state polling is excluded.

**Priority:** P0

**Dependencies:** [REQ-TERM-002](#req-term-002-websocket-connection-to-container-pty)

**Verification:** Automated: [Mobile behavior](../../web-ui/src/__tests__/lib/mobile-ac-coverage.test.ts), [terminal lifecycle](../../web-ui/src/__tests__/hooks/useTerminal.test.ts), [page controls](../../web-ui/src/__tests__/components/FloatingTerminalButtons.test.tsx); Manual: [Phone and tablet interaction](../../documentation/lanes/terminal-and-ide.md#mobile-platform-checks)

**Status:** Implemented

---

### REQ-MOB-002: Virtual keyboard opens reliably on tap

**Intent:** Tapping the terminal must reliably open the device's virtual keyboard, and the terminal must resize correctly to accommodate it.

**Applies To:** User

**Acceptance Criteria:**

1. The virtual keyboard overlay is activated before terminal focus to prevent keyboard/layout race conditions. <!-- @impl: web-ui/src/lib/mobile.ts::enableVirtualKeyboardOverlay --> <!-- @test: web-ui/src/__tests__/lib/mobile.test.ts (mobile.ts / REQ-MOB-002 (virtual keyboard opens reliably on tap) / REQ-MOB-001 (mobile detection + visualViewport handling) / REQ-MOB-010 (visualViewport resize triggers terminal refit cadence)) -->
2. The overlay mode is disabled on terminal exit so other inputs receive normal browser resizing. <!-- @impl: web-ui/src/lib/mobile.ts::disableVirtualKeyboardOverlay --> <!-- @test: web-ui/src/__tests__/lib/mobile.test.ts (mobile.ts / REQ-MOB-002 (virtual keyboard opens reliably on tap) / REQ-MOB-001 (mobile detection + visualViewport handling) / REQ-MOB-010 (visualViewport resize triggers terminal refit cadence)) -->
3. Keyboard height follows browser geometry changes without polling. <!-- @impl: web-ui/src/lib/mobile.ts::getKeyboardHeight --> <!-- @test: web-ui/src/__tests__/lib/mobile.test.ts (mobile.ts / REQ-MOB-002 (virtual keyboard opens reliably on tap) / REQ-MOB-001 (mobile detection + visualViewport handling) / REQ-MOB-010 (visualViewport resize triggers terminal refit cadence)) -->
4. Keep the terminal clear of the keyboard by reserving its height once, at the workspace for framed Code and per pane for phones and grids. <!-- @impl: web-ui/src/lib/mobile.ts::getKeyboardHeight --> <!-- @impl: web-ui/src/components/Layout.tsx::workspaceKeyboardInset --> <!-- @impl: web-ui/src/styles/pi-web-chat.css::.layout-workspace--framed[data-workspace-keyboard='open'] --> <!-- @impl: web-ui/src/styles/layout.css::.layout-workspace:not(.layout-workspace--framed) .terminal-wrapper --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyCodeFrame) --> <!-- @test: web-ui/src/__tests__/lib/mobile.test.ts (mobile.ts / REQ-MOB-002 (virtual keyboard opens reliably on tap) / REQ-MOB-001 (mobile detection + visualViewport handling) / REQ-MOB-010 (visualViewport resize triggers terminal refit cadence)) -->
5. Keyboard ownership decisions use current browser focus, not a cached value. <!-- @impl: web-ui/src/lib/mobile.ts::isFocusOnTerminalInput --> <!-- @test: web-ui/src/__tests__/lib/mobile.test.ts (mobile.ts / REQ-MOB-002 (virtual keyboard opens reliably on tap) / REQ-MOB-001 (mobile detection + visualViewport handling) / REQ-MOB-010 (visualViewport resize triggers terminal refit cadence)) -->
6. Terminal touch events cannot reach document listeners; outside touches remain unchanged, and cleanup removes the propagation shield. <!-- @impl: web-ui/src/lib/touch-gestures.ts::attachSwipeGestures --> <!-- @test: web-ui/src/__tests__/lib/touch-gestures.test.ts (touch-gestures / REQ-MOB-005 (swipe gestures arrow keys/scroll)) -->

**Constraints:**

- The overlay mode is only re-stamped on genuine state changes; redundant no-op toggles must not restart the stale-event ignore window.
- The stale-event ignore window applies only to genuine toggles.
- Run the touch-propagation shield in bubble phase after [REQ-MOB-005](#req-mob-005-swipe-gestures-send-arrow-keys-or-scroll)'s capture-phase swipe/scroll handlers.
- Use `stopPropagation`, never `preventDefault`, and preserve browser tap-to-click synthesis.

**Priority:** P0

**Dependencies:** [REQ-MOB-001](#req-mob-001-terminal-fully-usable-on-mobile-devices)

**Verification:** Automated: [mobile.test.ts](../../web-ui/src/__tests__/lib/mobile.test.ts), [touch-gestures.test.ts](../../web-ui/src/__tests__/lib/touch-gestures.test.ts)

**Status:** Implemented

---

### REQ-MOB-016: Mobile Terminal Input Compositor and Autocorrect Controls

**Intent:** Mobile terminal input must suppress native browser/IME behaviours that interfere with terminal typing while preserving the terminal's own gesture handling.

**Applies To:** User

**Acceptance Criteria:**

1. The Android IME native caret stays inside the terminal bounds. <!-- @impl: web-ui/src/lib/terminal-mobile-input.ts::setupMobileInput --> <!-- @manual -->
2. Autocorrect is suppressed at the OS level on mobile. <!-- @impl: web-ui/src/lib/terminal-mobile-input.ts::setupMobileInput --> <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (REQ-MOB-016 AC2: swaps a textarea created during terminal.open() for a password input and restores createElement afterward) -->

**Constraints:**

- The compositor isolation and autocorrect suppression are device/IME behaviours; visual/device verification is valid when no genuine unit-test seam exists.

**Priority:** P0

**Dependencies:** [REQ-MOB-002](#req-mob-002-virtual-keyboard-opens-reliably-on-tap)

**Verification:** Automated: [Terminal input lifecycle](../../web-ui/src/__tests__/hooks/useTerminal.test.ts); Manual: [Android compositor](../../documentation/lanes/terminal-and-ide.md#mobile-platform-checks)

**Status:** Implemented

---

### REQ-MOB-003: Samsung Internet keyboard viewport state

**Intent:** Compensate for Samsung Internet's bottom navigation viewport inflation without losing the pre-keyboard height reference. [REQ-MOB-024](#req-mob-024-samsung-stale-keyboard-geometry-filter) owns stale-event filtering.

**Applies To:** User

**Acceptance Criteria:**

1. Samsung's bottom-navigation-bar viewport inflation is compensated so keyboard height is calculated correctly. <!-- @impl: web-ui/src/lib/mobile.ts::getKeyboardHeight --> <!-- @test: web-ui/src/__tests__/lib/mobile.test.ts (getKeyboardHeight - Samsung compensation / REQ-MOB-003 (Samsung keyboard viewport state)) -->
2. The pre-keyboard viewport height reference is immutable after initialization, except on Galaxy Fold screen-switch events (large delta with keyboard closed). <!-- @impl: web-ui/src/lib/mobile.ts::baselineInnerHeight --> <!-- @test: web-ui/src/__tests__/lib/mobile.test.ts (mobile.ts / REQ-MOB-002 (virtual keyboard opens reliably on tap) / REQ-MOB-001 (mobile detection + visualViewport handling) / REQ-MOB-010 (visualViewport resize triggers terminal refit cadence)) -->
3. The pre-keyboard viewport height reference is never updated during keyboard close or any keyboard-state-reset path. <!-- @impl: web-ui/src/lib/mobile.ts::baselineInnerHeight --> <!-- @test: web-ui/src/__tests__/lib/mobile.test.ts (mobile.ts / REQ-MOB-002 (virtual keyboard opens reliably on tap) / REQ-MOB-001 (mobile detection + visualViewport handling) / REQ-MOB-010 (visualViewport resize triggers terminal refit cadence)) -->

**Constraints:**

- Samsung Internet Browser requires a separate detection path; apply [REQ-MOB-024](#req-mob-024-samsung-stale-keyboard-geometry-filter) to overlay geometry events.
- State recovery + UI configuration concerns live in [REQ-MOB-011](#req-mob-011-samsung-internet-keyboard-state-recovery).

**Priority:** P1

**Dependencies:** [REQ-MOB-002](#req-mob-002-virtual-keyboard-opens-reliably-on-tap)

**Verification:** Automated: [SettingsPanel.test.tsx](../../web-ui/src/__tests__/components/SettingsPanel.test.tsx), [mobile.test.ts](../../web-ui/src/__tests__/lib/mobile.test.ts)

**Status:** Implemented

---

### REQ-MOB-024: Samsung stale keyboard geometry filter

**Intent:** Ignore cached geometry events following a real Samsung Internet overlay transition without swallowing fresh events after repeated no-op calls.

**Applies To:** User

**Acceptance Criteria:**

1. Stale keyboard-geometry events (cached from previous toggles) are ignored within a 50ms window after the overlay state actually changes. <!-- @impl: web-ui/src/lib/mobile.ts::enableVirtualKeyboardOverlay --> <!-- @test: web-ui/src/__tests__/lib/mobile.test.ts (mobile.ts / REQ-MOB-002 (virtual keyboard opens reliably on tap) / REQ-MOB-001 (mobile detection + visualViewport handling) / REQ-MOB-010 (visualViewport resize triggers terminal refit cadence)) -->
2. The stale-event ignore window is only restamped on genuine overlay state changes; no-op calls do not restart it. <!-- @impl: web-ui/src/lib/mobile.ts::enableVirtualKeyboardOverlay --> <!-- @impl: web-ui/src/lib/mobile.ts::disableVirtualKeyboardOverlay --> <!-- @test: web-ui/src/__tests__/lib/mobile-ac-coverage.test.ts (REQ-MOB-002 AC1: enableVirtualKeyboardOverlay does NOT restamp ignore window on repeated calls (constraint)) -->

**Constraints:** Samsung Internet uses its separate detection path.

**Priority:** P1

**Dependencies:** [REQ-MOB-002](#req-mob-002-virtual-keyboard-opens-reliably-on-tap)

**Verification:** Automated: [mobile.test.ts](../../web-ui/src/__tests__/lib/mobile.test.ts), [mobile-ac-coverage.test.ts](../../web-ui/src/__tests__/lib/mobile-ac-coverage.test.ts)

**Status:** Implemented

---

## Mobile scroll and touch compatibility

### REQ-MOB-004: Scroll-drop detection during burst output

**Intent:** Burst output must preserve explicit terminal viewport ownership without treating xterm's normal full-buffer trimming as a browser reset.

**Applies To:** User

**Acceptance Criteria:**

1. The terminal viewport disables native scrolling on all devices so xterm's own scroll layer is the sole scroller. <!-- @impl: web-ui/src/styles/terminal.css::.xterm .xterm-viewport --> <!-- @test: web-ui/src/__tests__/lib/mobile-ac-coverage.test.ts (REQ-MOB-004 AC1: the terminal stylesheet disables native scrolling on the xterm viewport) --> <!-- @manual -->
2. Manual scroll intent transfers viewport ownership to the user, and that ownership persists until the viewport reaches the live bottom rather than expiring on a timer. <!-- @impl: web-ui/src/hooks/useScrollCorrection.ts::useScrollCorrection --> <!-- @test: web-ui/src/__tests__/hooks/useScrollCorrection.test.ts (REQ-TERM-014 AC2: manual scroll ownership persists when output trimming reaches zero) -->
3. A bottom-following scroll-event guard re-applies bottom alignment before paint and yields when the user owns the viewport. <!-- @impl: web-ui/src/hooks/useScrollCorrection.ts::useScrollCorrection --> <!-- @test: web-ui/src/__tests__/hooks/useScrollCorrection.test.ts (REQ-TERM-014: re-anchors a bottom-following terminal when scrollback trimming displaces it) -->
4. Streamed output is deferred while the user owns the viewport, so trimming never moves the owned viewport and no synthetic restoration or bottom snap is injected. <!-- @impl: web-ui/src/stores/terminal-output.ts::flushWriteBuffer --> <!-- @impl: web-ui/src/hooks/useScrollCorrection.ts::useScrollCorrection --> <!-- @test: web-ui/src/__tests__/stores/terminal.test.ts (REQ-TERM-014 AC3: defers streamed output while the user owns the viewport and flushes on bottom return) -->
5. Ordinary trim shifts, including shallow movement to the oldest available line, are not corrected while the user owns the viewport. <!-- @impl: web-ui/src/hooks/useScrollCorrection.ts::useScrollCorrection --> <!-- @test: web-ui/src/__tests__/hooks/useScrollCorrection.test.ts (REQ-MOB-004 AC4/AC5: keeps a shallow manually owned viewport at top when viewed lines age out) -->

**Constraints:**

- Post-write handling cannot override xterm's native anchor, including when it reaches zero.
- Frontend xterm scrollback is limited to 5000 lines, and agent-side virtual scrolling is disabled. <!-- @impl: web-ui/src/hooks/useTerminal.ts::scrollback = 5000 -->
- The host headless renderer retains 1000 lines. <!-- @impl: host/src/session.ts::Session -->
- Output deferral and its held-output cap are specified in [REQ-TERM-014](#req-term-014-terminal-scroll-anchoring-under-scrollback-trimming) AC3.
- The keyboard-transition correction + user-anchoring behavior live in [REQ-MOB-012](#req-mob-012-scroll-anchoring-during-keyboard-transitions).

**Priority:** P0

**Dependencies:** [REQ-TERM-008](#req-term-008-write-batching-at-30fps), [REQ-TERM-014](#req-term-014-terminal-scroll-anchoring-under-scrollback-trimming)

**Verification:** Automated: [Scroll ownership](../../web-ui/src/__tests__/hooks/useScrollCorrection.test.ts), [buffer deferral](../../web-ui/src/__tests__/stores/terminal.test.ts), [stylesheet contract](../../web-ui/src/__tests__/lib/mobile-ac-coverage.test.ts); Manual: [Native scrolling scenarios](../../documentation/lanes/terminal-and-ide.md#req-mob-004-test-scenarios)

**Status:** Implemented

---

### REQ-MOB-005: Swipe gestures send arrow keys or scroll

**Intent:** Horizontal swipes provide command-line navigation, while vertical swipes scroll either terminal scrollback or the active fullscreen application.

**Applies To:** User

**Acceptance Criteria:**

1. Horizontal swipe gestures (left/right) send arrow-key escape sequences to the terminal. <!-- @impl: web-ui/src/lib/touch-gestures.ts::attachSwipeGestures --> <!-- @test: web-ui/src/__tests__/lib/touch-gestures.test.ts (touch-gestures / REQ-MOB-005 (swipe gestures arrow keys/scroll)) -->
2. While the finger is held, arrow-key sends auto-repeat at roughly twelve times per second. <!-- @impl: web-ui/src/lib/touch-gestures.ts::attachSwipeGestures --> <!-- @test: web-ui/src/__tests__/lib/touch-gestures.test.ts (touch-gestures / REQ-MOB-005 (swipe gestures arrow keys/scroll)) -->
3. Touch cleanup runs before terminal gesture handling and is not skipped if that handling stops event propagation. <!-- @impl: web-ui/src/lib/touch-gestures.ts::attachSwipeGestures --> <!-- @test: web-ui/src/__tests__/lib/touch-gestures.test.ts (touch-gestures / REQ-MOB-005 (swipe gestures arrow keys/scroll)) -->
4. The repeat is always cleared when the finger lifts or the touch is cancelled. <!-- @impl: web-ui/src/lib/touch-gestures.ts::attachSwipeGestures --> <!-- @test: web-ui/src/__tests__/lib/touch-gestures.test.ts (touch-gestures / REQ-MOB-005 (swipe gestures arrow keys/scroll)) -->
5. When the keyboard is closed and terminal scrollback is active, vertical swipes scroll that buffer directly. <!-- @impl: web-ui/src/lib/touch-gestures.ts::attachSwipeGestures --> <!-- @test: web-ui/src/__tests__/lib/touch-gestures.test.ts (scrolls the buffer on vertical swipe when keyboard is closed) -->
6. Classic converts accumulated swipe distance into whole-line steps according to the terminal's font metrics. <!-- @impl: web-ui/src/lib/touch-gestures.ts::attachSwipeGestures --> <!-- @test: web-ui/src/__tests__/lib/touch-gestures.test.ts (should scroll proportionally to finger movement including threshold distance) -->
7. When the keyboard is open, vertical swipes send arrow keys while horizontal swipes remain available, regardless of any fullscreen application wheel capture. <!-- @impl: web-ui/src/lib/touch-gestures.ts::attachSwipeGestures --> <!-- @test: web-ui/src/__tests__/lib/touch-gestures.test.ts (REQ-MOB-005 AC7: keyboard-open vertical swipes send arrow keys even under fullscreen wheel tracking) -->

**Constraints:**

- Normal scrollback uses xterm's buffer service directly ([REQ-TERM-014](#req-term-014-terminal-scroll-anchoring-under-scrollback-trimming)).
- Classic alternate-screen scrolling uses xterm's public DOM wheel pipeline with inertia; Herdr uses proportional wheel steps without inertia.

**Priority:** P1

**Dependencies:** [REQ-MOB-001](#req-mob-001-terminal-fully-usable-on-mobile-devices), [REQ-TERM-002](#req-term-002-websocket-connection-to-container-pty)

**Verification:** Automated: [touch-gestures.test.ts](../../web-ui/src/__tests__/lib/touch-gestures.test.ts)

**Status:** Implemented

---

### REQ-MOB-017: Fullscreen application touch scrolling

**Intent:** Keyboard-closed vertical swipes navigate application-owned history when a fullscreen terminal program uses the alternate buffer, preserving mobile access to conversations that do not use terminal scrollback.

**Applies To:** User

**Acceptance Criteria:**

1. With the keyboard closed, vertical swipes navigate a fullscreen application's alternate-buffer history. <!-- @impl: web-ui/src/lib/touch-gestures.ts::attachSwipeGestures --> <!-- @test: web-ui/src/__tests__/lib/touch-gestures.test.ts (REQ-MOB-017 AC1-AC2: routes proportional Herdr wheel steps without inertia) --> <!-- @test: web-ui/src/__tests__/lib/touch-gestures.test.ts (REQ-MOB-017 AC3: preserves classic fullscreen wheel forwarding) -->
2. A keyboard-closed Herdr swipe emits proportional wheel steps from accumulated finger distance and stops when the finger lifts. <!-- @impl: web-ui/src/lib/touch-gestures.ts::attachSwipeGestures --> <!-- @test: web-ui/src/__tests__/lib/touch-gestures.test.ts (REQ-MOB-017 AC1-AC2: routes proportional Herdr wheel steps without inertia) -->
3. Classic preserves its existing fullscreen wheel forwarding. <!-- @impl: web-ui/src/lib/touch-gestures.ts::attachSwipeGestures --> <!-- @impl: host/src/session.ts::attach --> <!-- @test: web-ui/src/__tests__/lib/touch-gestures.test.ts (REQ-MOB-017 AC3: preserves classic fullscreen wheel forwarding) --> <!-- @test: host/__tests__/session-wire-protocol.test.js (REQ-TERM-044 AC1 / REQ-MOB-017 AC3: fullscreen mouse input survives attach) -->

**Constraints:**

- Normal scrollback remains owned by [REQ-MOB-005](#req-mob-005-swipe-gestures-send-arrow-keys-or-scroll).
- While the keyboard is open, vertical swipes remain terminal input ([REQ-MOB-005](#req-mob-005-swipe-gestures-send-arrow-keys-or-scroll) AC7); wheel routing never applies.

**Priority:** P1

**Dependencies:** [REQ-MOB-005](#req-mob-005-swipe-gestures-send-arrow-keys-or-scroll), [REQ-TERM-002](#req-term-002-websocket-connection-to-container-pty)

**Verification:** Automated: [Fullscreen gesture routing](../../web-ui/src/__tests__/lib/touch-gestures.test.ts), [attached fullscreen input](../../host/__tests__/session-wire-protocol.test.js)

**Status:** Implemented

---

### REQ-MOB-020: Terminal touch activation

**Intent:** A mobile tap activates one terminal control without duplicate activation or changes to Classic tap behavior.

**Applies To:** User

**Acceptance Criteria:**

1. A stationary single-finger Herdr tap activates the control at the touched location exactly once. <!-- @impl: web-ui/src/lib/touch-gestures.ts::attachSwipeGestures --> <!-- @impl: web-ui/src/lib/herdr-mouse.ts::sendHerdrTap --> <!-- @test: web-ui/src/__tests__/lib/touch-gestures.test.ts (REQ-MOB-020 AC1: forwards one deterministic tap and suppresses compatibility mouse events) --> <!-- @test: web-ui/src/__tests__/lib/herdr-mouse.test.ts (sends a touch tap as one press/release pair at one computed cell) -->
2. A touch that becomes a movement gesture does not activate a control. <!-- @impl: web-ui/src/lib/touch-gestures.ts::attachSwipeGestures --> <!-- @test: web-ui/src/__tests__/lib/touch-gestures.test.ts (REQ-MOB-020 AC2: suppresses every touch-derived mouse event after movement) -->
3. A cancelled touch does not activate a control. <!-- @impl: web-ui/src/lib/touch-gestures.ts::attachSwipeGestures --> <!-- @test: web-ui/src/__tests__/lib/touch-gestures.test.ts (REQ-MOB-020 AC3: does not activate a tap after cancellation) -->
4. Classic stationary tap behavior remains unchanged. <!-- @impl: web-ui/src/lib/touch-gestures.ts::attachSwipeGestures --> <!-- @test: web-ui/src/__tests__/lib/touch-gestures.test.ts (REQ-MOB-020 AC4: preserves the Classic stationary tap path without a synthetic mouse sequence) -->

**Constraints:** Long press and multi-touch do not activate the addressed control.

**Priority:** P1

**Dependencies:** [REQ-MOB-005](#req-mob-005-swipe-gestures-send-arrow-keys-or-scroll), [REQ-TERM-002](#req-term-002-websocket-connection-to-container-pty)

**Verification:** Automated: [Gesture suppression](../../web-ui/src/__tests__/lib/touch-gestures.test.ts), [Herdr cell activation](../../web-ui/src/__tests__/lib/herdr-mouse.test.ts); Manual: [Samsung tap activation](../../documentation/lanes/terminal-and-ide.md#mobile-platform-checks)

**Status:** Implemented

---

### REQ-MOB-022: Herdr mobile input focus and viewport

**Intent:** Trusted Herdr taps coordinate mobile input focus with application-owned fullscreen history.

**Applies To:** User

**Acceptance Criteria:**

1. A stationary Herdr tap opens mobile input when the keyboard is closed. <!-- @impl: web-ui/src/lib/terminal-mobile-input.ts::focusMobileTerminal --> <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (REQ-MOB-022 AC1/AC3: activates the pane and snaps Pi fullscreen history before opening mobile input) --> <!-- @manual: On Samsung Internet with the keyboard closed, tap Pi input and confirm the keyboard opens. -->
2. A stationary Herdr tap remains usable while the keyboard is open. <!-- @impl: web-ui/src/lib/touch-gestures.ts::attachSwipeGestures --> <!-- @test: web-ui/src/__tests__/lib/touch-gestures.test.ts (REQ-MOB-022 AC2: forwards a keyboard-open tap through sub-threshold jitter) --> <!-- @manual: On Samsung Internet with the keyboard open, tap Pi input and Herdr controls and confirm each activates once without selection. -->
3. Opening mobile input from a trusted Herdr tap resets application-owned fullscreen history to the live bottom. <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (REQ-MOB-022 AC1/AC3: activates the pane and snaps Pi fullscreen history before opening mobile input) --> <!-- @manual: In Samsung Internet, scroll Pi history up with the keyboard closed, tap to open the keyboard, and confirm the latest output and prompt become visible. -->
4. Tapping Herdr while mobile input is already open does not reset the application-owned viewport. <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (REQ-MOB-022 AC4: does not reset Pi fullscreen history when mobile input is already open) --> <!-- @manual: With the keyboard open and Pi history scrolled up, tap a control and confirm the viewport stays fixed. -->
5. A confirmed Herdr scroll releases stale mobile-input focus so the keyboard remains closed. <!-- @impl: web-ui/src/lib/touch-gestures.ts::attachSwipeGestures --> <!-- @test: web-ui/src/__tests__/lib/touch-gestures.test.ts (REQ-MOB-022 AC5: releases stale Herdr input focus when scrolling without changing Classic) --> <!-- @manual: In Samsung Internet with the keyboard closed, scroll Herdr and confirm the keyboard remains closed after release. -->

**Constraints:** Classic terminal focus and viewport behavior remain unchanged.

**Priority:** P1

**Dependencies:** [REQ-MOB-002](#req-mob-002-virtual-keyboard-opens-reliably-on-tap), [REQ-MOB-017](#req-mob-017-fullscreen-application-touch-scrolling), [REQ-MOB-020](#req-mob-020-terminal-touch-activation)

**Verification:** Manual: [Herdr focus and history](../../documentation/lanes/terminal-and-ide.md#mobile-platform-checks)

**Status:** Implemented

---

### REQ-MOB-023: Opt-in mobile input diagnostics

**Intent:** A user can capture bounded mobile browser input evidence without exposing terminal content.

**Applies To:** User

**Acceptance Criteria:**

1. Explicitly opting into mobile input diagnostics displays the input and viewport diagnostic overlay. <!-- @manual: Open a terminal URL with `debug=1` and confirm the diagnostic overlay appears. -->
2. The input trace retains at most the twelve newest event records. <!-- @impl: web-ui/src/lib/touch-event-debug.ts::attachTouchEventDebug --> <!-- @test: web-ui/src/__tests__/lib/touch-event-debug.test.ts (REQ-MOB-023 AC2-AC4: bounds content-free input metadata and move counts) -->
3. The overlay reports input ordering, final cancellation, touch origin, target, focus, move count, and keyboard geometry. <!-- @impl: web-ui/src/lib/touch-event-debug.ts::attachTouchEventDebug --> <!-- @manual: Reproduce a terminal touch and confirm the overlay reports input events and viewport state. -->
4. The input trace does not record terminal text. <!-- @impl: web-ui/src/lib/touch-event-debug.ts::attachTouchEventDebug --> <!-- @test: web-ui/src/__tests__/lib/touch-event-debug.test.ts (REQ-MOB-023 AC2-AC4: bounds content-free input metadata and move counts) -->

**Constraints:** Diagnostics activate only through the explicit query parameter and retain no server-side state.

**Priority:** P2

**Dependencies:** [REQ-MOB-003](#req-mob-003-samsung-internet-keyboard-viewport-state), [REQ-MOB-020](#req-mob-020-terminal-touch-activation)

**Verification:** Automated: [Content-free trace bounds](../../web-ui/src/__tests__/lib/touch-event-debug.test.ts); Manual: [Opt-in overlay](../../documentation/lanes/terminal-and-ide.md#mobile-platform-checks)

**Status:** Implemented

---

## Mobile auxiliary input and cursor compatibility

### REQ-MOB-006: Sticky Ctrl button for mobile

**Intent:** Mobile users can send Ctrl-modified key sequences (Ctrl+C, Ctrl+D, etc.) without a physical keyboard by using a persistent on-screen Ctrl button.

**Applies To:** User

**Acceptance Criteria:**

1. A floating Ctrl button is visible on mobile when the terminal keyboard is open. <!-- @impl: web-ui/src/components/FloatingTerminalButtons.tsx::FloatingTerminalButtons --> <!-- @test: web-ui/src/__tests__/components/FloatingTerminalButtons.test.tsx (FloatingTerminalButtons / REQ-MOB-006 (sticky Ctrl button)) -->
2. Tapping the Ctrl button enters a sticky state for up to five seconds; the next key press while active is sent as a Ctrl-modified sequence. <!-- @impl: web-ui/src/lib/terminal-mobile-input.ts::activateStickyCtrl --> <!-- @impl: web-ui/src/components/FloatingTerminalButtons.tsx::FloatingTerminalButtons --> <!-- @test: web-ui/src/__tests__/lib/terminal-mobile-input.test.ts (sticky Ctrl / REQ-MOB-006 (sticky Ctrl button state machine)) -->
3. Common sequences (Ctrl+C for interrupt, Ctrl+D for EOF) work correctly via the sticky Ctrl mechanism. <!-- @impl: web-ui/src/lib/terminal-mobile-input.ts::resolveKeyAction --> <!-- @test: web-ui/src/__tests__/lib/terminal-mobile-input.test.ts (returns SIGINT sequence (Ctrl+C = 0x03) when no selection) -->
4. The Ctrl button state resets after one modified key press (single-use sticky behavior). <!-- @impl: web-ui/src/lib/terminal-mobile-input.ts::deactivateStickyCtrl --> <!-- @test: web-ui/src/__tests__/lib/terminal-mobile-input.test.ts (sticky Ctrl / REQ-MOB-006 (sticky Ctrl button state machine)) -->
5. The Ctrl button does not interfere with normal text input when not activated. <!-- @impl: web-ui/src/lib/terminal-mobile-input.ts::resolveKeyAction --> <!-- @test: web-ui/src/__tests__/lib/terminal-mobile-input.test.ts (sticky Ctrl / REQ-MOB-006 (sticky Ctrl button state machine)) -->

**Constraints:**

- The button must be positioned to avoid overlapping with the virtual keyboard or terminal content.
- The button is part of the floating button UI layer alongside other mobile controls.

**Priority:** P0

**Dependencies:** [REQ-MOB-001](#req-mob-001-terminal-fully-usable-on-mobile-devices), [REQ-MOB-002](#req-mob-002-virtual-keyboard-opens-reliably-on-tap)

**Verification:** Automated: [FloatingTerminalButtons.test.tsx](../../web-ui/src/__tests__/components/FloatingTerminalButtons.test.tsx), [terminal-mobile-input.test.ts](../../web-ui/src/__tests__/lib/terminal-mobile-input.test.ts)

**Status:** Implemented

---

### REQ-MOB-007: Voice input via Web Speech API

**Intent:** Users can dictate text into the terminal using the device microphone, providing an alternative input method on mobile (and desktop).

**Applies To:** User

**Acceptance Criteria:**

1. Voice input uses the browser's Web Speech API where available. <!-- @impl: web-ui/src/lib/speech-input.ts::isSpeechSupported --> <!-- @test: web-ui/src/__tests__/lib/speech-input.test.ts (speech-input / REQ-MOB-007 (voice input via Web Speech API)) -->
2. Voice capture and delivery work without keyboard input or terminal-input focus. <!-- @impl: web-ui/src/lib/speech-input.ts::startListening --> <!-- @test: web-ui/src/__tests__/lib/speech-input.test.ts (speech-input / REQ-MOB-007 (voice input via Web Speech API)) -->
3. On mobile, a floating microphone button starts recognition. <!-- @impl: web-ui/src/components/FloatingTerminalButtons.tsx::FloatingTerminalButtons --> <!-- @test: web-ui/src/__tests__/components/FloatingTerminalButtons.test.tsx (REQ-MOB-013 AC1: dismisses the mobile keyboard before speech may issue a first prompt when permission state is unknown) -->
4. Each activation captures one utterance; recognition auto-deactivates after the user pauses. <!-- @impl: web-ui/src/lib/speech-input.ts::startListening --> <!-- @test: web-ui/src/__tests__/lib/speech-input.test.ts (configures recognition with correct defaults) --> <!-- @test: web-ui/src/__tests__/lib/speech-input.test.ts (onend resets listening state and calls onEnd callback) -->
5. Final transcribed text is sent to the terminal as keyboard input. <!-- @impl: web-ui/src/lib/speech-input.ts::startListening --> <!-- @test: web-ui/src/__tests__/lib/speech-input.test.ts (speech-input / REQ-MOB-007 (voice input via Web Speech API)) -->
6. The mic button is hidden on browsers that do not support the Web Speech API. <!-- @impl: web-ui/src/lib/speech-input.ts::isSpeechSupported --> <!-- @test: web-ui/src/__tests__/components/FloatingTerminalButtons.test.tsx (hides desktop mic button when speech not supported) --> <!-- @test: web-ui/src/__tests__/components/FloatingTerminalButtons.test.tsx (hides the unsupported mobile microphone while keeping terminal controls available) -->
7. On desktop, a small mic icon and a `Ctrl+Space` keyboard shortcut toggle voice input. <!-- @impl: web-ui/src/components/FloatingTerminalButtons.tsx::FloatingTerminalButtons --> <!-- @impl: web-ui/src/hooks/useTerminal.ts::initializeTerminal --> <!-- @test: web-ui/src/__tests__/components/FloatingTerminalButtons.test.tsx (renders desktop mic button when not touch device and speech supported) --> <!-- @test: web-ui/src/__tests__/components/FloatingTerminalButtons.test.tsx (starts dictation on desktop mic click and stops it on the next click) --> <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (starts dictation through the installed Ctrl+Space handler and stops it on the next shortcut) -->

**Constraints:**

- Reliability over features: one utterance per activation, no interim results.
- The first-use permission-prompt pattern and IME composition compatibility live in [REQ-MOB-013](#req-mob-013-mobile-input-system-platform-compatibility).

**Priority:** P2

**Dependencies:** [REQ-MOB-001](#req-mob-001-terminal-fully-usable-on-mobile-devices)

**Verification:** Automated: [FloatingTerminalButtons.test.tsx](../../web-ui/src/__tests__/components/FloatingTerminalButtons.test.tsx), [speech-input.test.ts](../../web-ui/src/__tests__/lib/speech-input.test.ts), [useTerminal.test.ts](../../web-ui/src/__tests__/hooks/useTerminal.test.ts)

**Status:** Implemented

---

### REQ-MOB-008: Cursor visible for all supported agents

**Intent:** The terminal cursor must be visible and correctly rendered for all supported CLI agents (Claude Code, Copilot, etc.) without duplication or visual artifacts.

**Applies To:** User

**Acceptance Criteria:**

1. The terminal cursor is enabled and displays as a blinking bar. <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (initializeTerminal creates Terminal with correct options) -->
2. Cursor colors match the Codeflare theme palette. <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> <!-- @manual -->
3. Application styling does not hide the native terminal cursor. <!-- @manual -->
4. The cursor is not hidden in alternate buffer mode; only explicit DECTCEM hide sequences from the connected agent suppress it. <!-- @impl: web-ui/src/hooks/useTerminal.ts::DECTCEM_CURSOR_PARAM --> <!-- @manual: In each supported agent, enter and exit the alternate buffer and confirm the cursor remains visible until an explicit DECTCEM hide sequence. -->
5. No double-cursor duplication occurs between the terminal's native cursor and the agent's ANSI cursor on supported agent versions. <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> <!-- @manual -->
6. Android IME caret isolation under [REQ-MOB-016](#req-mob-016-mobile-terminal-input-compositor-and-autocorrect-controls) does not change native terminal cursor visibility. <!-- @impl: web-ui/src/lib/terminal-mobile-input.ts::setupMobileInput --> <!-- @manual -->

**Constraints:**

- Cursor visibility depends on the agent version using the terminal's native cursor layer.

**Priority:** P1

**Dependencies:** [REQ-TERM-002](#req-term-002-websocket-connection-to-container-pty)

**Verification:** Automated: [Terminal cursor configuration](../../web-ui/src/__tests__/hooks/useTerminal.test.ts); Manual: [Cursor layers and visibility](../../documentation/lanes/terminal-and-ide.md#mobile-platform-checks)

**Status:** Implemented

---

## Mobile visibility, fit and keyboard recovery compatibility

### REQ-MOB-009: Visibility return recovers keyboard state

**Intent:** When the browser is backgrounded and returned to, keyboard state signals must be reset so the terminal functions correctly without manual intervention.

**Applies To:** User

**Acceptance Criteria:**

1. On visibility return, focus restoration first resets all keyboard-state signals and re-enables the virtual-keyboard overlay before refocusing the input. <!-- @impl: web-ui/src/lib/terminal-mobile-input.ts::setupMobileInput --> <!-- @manual -->
2. Returning to the visible document resets the same keyboard state even if focus restoration never fires. <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (Visibility Return Keyboard Reset / REQ-MOB-009 (visibility-return keyboard recovery)) -->
3. The keyboard-state reset is unconditional because cached browser geometry is stale on resume. <!-- @impl: web-ui/src/lib/mobile.ts::forceResetKeyboardState --> <!-- @test: web-ui/src/__tests__/lib/mobile.test.ts (REQ-MOB-001 AC4: should reset signals and re-sync baseline when keyboard is closed (boundingRect.height=0)) -->
4. On Samsung, the dashboard bounce ([REQ-MOB-011](#req-mob-011-samsung-internet-keyboard-state-recovery)) replaces focus-based recovery. <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (Samsung: bounces through dashboard on visibility return to reset keyboard state) -->
5. On Samsung, the virtual-keyboard overlay re-enable is delayed enough on visibility return that stale browser keyboard-geometry events arrive inside the ignore window. <!-- @impl: web-ui/src/lib/terminal-mobile-input.ts::setupMobileInput --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (Visibility Return Keyboard Reset / REQ-MOB-009 (visibility-return keyboard recovery)) -->
6. Any WebSockets dropped while the page was hidden are re-established on visibility return. <!-- @impl: web-ui/src/stores/terminal.ts::reconnectOnVisibilityReturn --> <!-- @test: web-ui/src/__tests__/stores/terminal.test.ts (REQ-TERM-020 AC3: visibility return restarts visible disconnected and connecting panes without replacing connected panes) --> <!-- @test: web-ui/src/__tests__/stores/terminal-connect-timeout.test.ts (pauses reconnect while hidden and resumes on visibility return) -->

**Constraints:**

- Visibility-return recovery does not rely on cached browser geometry.
- Chrome and Samsung paths are separate; Samsung requires full session deactivation/reactivation.

**Priority:** P1

**Dependencies:** [REQ-MOB-002](#req-mob-002-virtual-keyboard-opens-reliably-on-tap), [REQ-MOB-003](#req-mob-003-samsung-internet-keyboard-viewport-state)

**Verification:** Automated: [Layout.test.tsx](../../web-ui/src/__tests__/components/Layout.test.tsx), [mobile.test.ts](../../web-ui/src/__tests__/lib/mobile.test.ts), [terminal-connect-timeout.test.ts](../../web-ui/src/__tests__/stores/terminal-connect-timeout.test.ts); Manual: [REQ-MOB-009 procedure](../../documentation/lanes/terminal-and-ide.md#req-mob-009-manual-qualification)

**Status:** Implemented

---

<a id="req-mob-018-decorative-webgl-retirement-on-mobile-background-and-context-loss"></a>
### REQ-MOB-018: Decorative WebGL canvas retirement

**Intent:** The app's decorative WebGL canvas retires when mobile backgrounding or graphics-context loss makes continued rendering unreliable, preserving a stable dark application surface.

**Applies To:** User

**Acceptance Criteria:**

1. Backgrounding on a coarse-pointer device permanently retires the decorative WebGL canvas. <!-- @impl: web-ui/src/components/SplashCursor.tsx::SplashCursor --> <!-- @test: web-ui/src/__tests__/components/SplashCursor.test.tsx (REQ-MOB-018 AC1: retires a coarse-pointer canvas when the page is backgrounded) -->
2. WebGL context loss permanently retires the canvas on any device. <!-- @impl: web-ui/src/components/SplashCursor.tsx::SplashCursor --> <!-- @test: web-ui/src/__tests__/components/SplashCursor.test.tsx (REQ-MOB-018 AC2: context loss permanently retires the canvas without requesting restoration) -->
3. After WebGL context loss, the app root's dark CSS surface remains visible. <!-- @impl: web-ui/src/index.css::#root --> <!-- @manual -->
4. The decorative fluid solver spaces draws at least one sixtieth of a second apart. <!-- @impl: web-ui/src/lib/splash-cursor-logic.ts::createSplashFrameLoop --> <!-- @test: web-ui/src/__tests__/lib/splash-frame-loop.test.ts (bounds draws at %i Hz, stops after idle, and wakes on new input) -->
5. After two seconds without input, the animation clears and stops drawing until pointer activity resumes. <!-- @impl: web-ui/src/lib/splash-cursor-logic.ts::createSplashFrameLoop --> <!-- @test: web-ui/src/__tests__/lib/splash-frame-loop.test.ts (bounds draws at %i Hz, stops after idle, and wakes on new input) -->
6. After an idle resize, the first click places the splash at the pointer’s position in the resized canvas. <!-- @impl: web-ui/src/lib/splash-cursor-logic.ts::createSplashSimulation --> <!-- @test: web-ui/src/__tests__/lib/splash-frame-loop.test.ts (places the first splat under the pointer after an idle resize) -->

**Constraints:**

- The canvas is decorative and does not request context restoration after retirement.

**Priority:** P2

**Dependencies:** None.

**Verification:** Automated: [Canvas retirement](../../web-ui/src/__tests__/components/SplashCursor.test.tsx), [Animation timing](../../web-ui/src/__tests__/lib/splash-frame-loop.test.ts); Manual: [Rendered context loss](../../documentation/lanes/terminal-and-ide.md#mobile-platform-checks)

**Status:** Implemented

---

### REQ-MOB-010: FitAddon fit calls are coordinated

**Intent:** Multiple code paths that trigger terminal-fit recalculation must not conflict with each other or cause visual artifacts.

**Applies To:** User

**Acceptance Criteria:**

1. After a completed keyboard refit, viewport resizing fits the terminal to its visible container. <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (REQ-MOB-010 AC1/AC2: fits after viewport resizing once keyboard refit finishes) -->
2. A viewport resize cannot trigger a competing fit while keyboard refit is in progress. <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (REQ-MOB-010 AC2: suppresses competing fits while a keyboard refit is pending) -->
3. While the mobile keyboard is open, a keyboard-height refit scrolls the buffer to the bottom. <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (REQ-MOB-021 AC2: fits the visible container after keyboard geometry changes) -->
4. Without the keyboard open (desktop or mobile), scroll-to-bottom only runs when the user was already at the bottom; scrollback position is preserved otherwise. <!-- @impl: web-ui/src/stores/terminal-layout.ts::refitAllTerminalsExported --> <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (useTerminal hook) --> <!-- @test: web-ui/src/__tests__/stores/terminal-layout.test.ts (REQ-MOB-010 AC4: refitting a scrolled terminal preserves its visible history) -->
5. With the keyboard open, viewport resize alone does not snap to the bottom. <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (useTerminal hook) -->
6. The shared layout refit does not send a resize message when dimensions are unchanged. The terminal ResizeObserver and the Herdr visibility repaint use separate resize paths. <!-- @impl: web-ui/src/stores/terminal-layout.ts::refitAllTerminalsExported --> <!-- @test: web-ui/src/__tests__/stores/terminal-layout.test.ts (does NOT send a resize message when fit() leaves cols/rows unchanged) -->
7. A visible Herdr terminal restores a current fitted surface when the document returns from hidden state. <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (forces a repaint and same-size PTY resize when a hidden page becomes visible) -->

**Constraints:**

- Cleanup after a cancelled keyboard refit clears the refit gate.
- Keyboard refits and activation own explicit mobile bottom anchoring. Output writes do not reposition the viewport; generic correction is suppressed while a touch keyboard is open ([REQ-TERM-008](#req-term-008-write-batching-at-30fps), [REQ-MOB-012](#req-mob-012-scroll-anchoring-during-keyboard-transitions)).

**Priority:** P1

**Dependencies:** [REQ-MOB-002](#req-mob-002-virtual-keyboard-opens-reliably-on-tap), [REQ-TERM-008](#req-term-008-write-batching-at-30fps)

**Verification:** Automated: [useTerminal.test.ts](../../web-ui/src/__tests__/hooks/useTerminal.test.ts), [terminal-layout.test.ts](../../web-ui/src/__tests__/stores/terminal-layout.test.ts)

**Status:** Implemented

---

### REQ-MOB-021: Terminal follows visible container changes

**Intent:** Terminal activation and mobile keyboard geometry changes keep the rendered terminal aligned with its visible container.

**Applies To:** User

**Acceptance Criteria:**

1. Activating a terminal fits it to the visible container before publishing its PTY dimensions. <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (REQ-MOB-021 AC1: fits the visible container when a terminal becomes active) -->
2. A mobile keyboard geometry change refits the visible terminal before publishing its PTY dimensions. <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (REQ-MOB-021 AC2: fits the visible container after keyboard geometry changes) -->
3. Regular and Fullscreen use every complete terminal column without reserving an xterm scrollbar gutter. Preserve Regular scrollback, input and Fullscreen's own indicator across resizing and mode changes. <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (REQ-MOB-021 AC3: fits all complete columns in the normal and alternate buffers without sacrificing scrollback) --> <!-- @manual: In a mobile terminal, resize, type at the last column, scroll through Regular history and switch to Fullscreen; verify its rightmost indicator is intact without a second gutter. -->

**Constraints:** None.

**Priority:** P1

**Dependencies:** [REQ-MOB-010](#req-mob-010-fitaddon-fit-calls-are-coordinated)

**Verification:** Automated: [useTerminal.test.ts](../../web-ui/src/__tests__/hooks/useTerminal.test.ts); Manual: [Verify terminal width on mobile](../../documentation/lanes/terminal-and-ide.md#verify-terminal-width-on-mobile)

**Status:** Implemented

---

### REQ-MOB-011: Samsung Internet keyboard state recovery

**Intent:** Samsung's back-button dismiss and browser-resume paths leave the VirtualKeyboard compositor in stale states. State must be force-reset on those edges, and the user must be able to tell codeflare where Samsung's address bar sits (the API does not expose it).

**Applies To:** User

**Acceptance Criteria:**

1. Samsung's back-button keyboard dismiss is intercepted; all keyboard-state signals are reset on that event. <!-- @impl: web-ui/src/lib/mobile.ts::forceResetKeyboardState --> <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (Samsung focusout keyboard dismiss (Fix 1) / REQ-MOB-011 (Samsung keyboard state recovery)) -->
2. Samsung browser resume uses an automatic dashboard bounce (deactivate then reactivate the session after a brief delay) to reset the unreliable keyboard compositor state. <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (Visibility Return Keyboard Reset / REQ-MOB-009 (visibility-return keyboard recovery)) -->
3. Samsung's address-bar position is configured via a user-settings toggle because no browser API exposes it. <!-- @impl: web-ui/src/components/SettingsPanel.tsx::SettingsPanel --> <!-- @impl: web-ui/src/components/settings/AppearanceSection.tsx::AppearanceSection --> <!-- @impl: web-ui/src/lib/mobile.ts::getKeyboardHeight --> <!-- @test: web-ui/src/__tests__/components/SettingsPanel.test.tsx (should show Samsung section when Samsung browser) --> <!-- @test: web-ui/src/__tests__/components/SettingsPanel.test.tsx (should toggle Samsung address bar setting off when clicked) --> <!-- @test: web-ui/src/__tests__/components/SettingsPanel.test.tsx (should load Samsung address bar setting from localStorage) -->

**Notes:** Samsung Internet manual verification checklist lives in [documentation/lanes/terminal-and-ide.md](../../documentation/lanes/terminal-and-ide.md#samsung-internet-quirks).

**Constraints:**

- Samsung session re-initialisation briefly waits between deactivation and reactivation for cleanup to settle.
- Samsung input resume does not auto-focus the terminal; the keyboard stays closed until the user taps.

**Priority:** P1

**Dependencies:** [REQ-MOB-003](#req-mob-003-samsung-internet-keyboard-viewport-state)

**Verification:** Automated: [Layout.test.tsx](../../web-ui/src/__tests__/components/Layout.test.tsx), [SettingsPanel.test.tsx](../../web-ui/src/__tests__/components/SettingsPanel.test.tsx), [useTerminal.test.ts](../../web-ui/src/__tests__/hooks/useTerminal.test.ts)

**Status:** Implemented

---

### REQ-MOB-012: Scroll anchoring during keyboard transitions

**Intent:** Mobile keyboard mode must explicitly own terminal fit and bottom anchoring while open, without competing with generic scroll correction or changing the established swipe-input contract.

**Applies To:** User

**Acceptance Criteria:**

1. Batched output leaves native terminal scrollback shifts intact without a separate write-side position correction. <!-- @impl: web-ui/src/stores/terminal-output.ts::flushWriteBuffer --> <!-- @test: web-ui/src/__tests__/stores/terminal.test.ts (REQ-TERM-014 AC3: writes batched output without viewport correction when $name) -->
2. Opening the touch keyboard performs the established fit-and-bottom transition. <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (REQ-MOB-021 AC2: fits the visible container after keyboard geometry changes) -->
3. Generic viewport correction remains inactive while the touch keyboard is open. <!-- @impl: web-ui/src/hooks/useScrollCorrection.ts::useScrollCorrection --> <!-- @test: web-ui/src/__tests__/hooks/useScrollCorrection.test.ts (REQ-MOB-012 AC3: freezes correction-owned viewport movement while the touch keyboard is open) -->
4. Closing the touch keyboard hands viewport correction back to bottom-following mode. <!-- @impl: web-ui/src/hooks/useScrollCorrection.ts::useScrollCorrection --> <!-- @test: web-ui/src/__tests__/hooks/useScrollCorrection.test.ts (REQ-MOB-012 AC4: keyboard close hands viewport ownership back to bottom following) -->
5. After keyboard control ends, manual scroll ownership persists until the viewport returns to bottom. <!-- @impl: web-ui/src/hooks/useScrollCorrection.ts::useScrollCorrection --> <!-- @test: web-ui/src/__tests__/hooks/useScrollCorrection.test.ts (REQ-MOB-012 AC5: keyboard transition preserves later manual viewport ownership) -->

**Constraints:**

- Keyboard-open bottom anchoring is intentional and has priority over manual scrollback.
- The touch-keyboard exception applies only when both touch capability and virtual-keyboard-open state are present.

**Priority:** P0

**Dependencies:** [REQ-MOB-004](#req-mob-004-scroll-drop-detection-during-burst-output), [REQ-TERM-014](#req-term-014-terminal-scroll-anchoring-under-scrollback-trimming)

**Verification:** Automated: [Scroll events](../../web-ui/src/__tests__/hooks/useScrollCorrection.test.ts), [keyboard lifecycle](../../web-ui/src/__tests__/hooks/useTerminal.test.ts), [buffered writes](../../web-ui/src/__tests__/stores/terminal.test.ts)

**Status:** Implemented

---

### REQ-MOB-019: Keyboard-mode swipe semantics

**Intent:** Vertical terminal swipes remain typing input while the touch keyboard is open and return to scrollback navigation once keyboard mode ends.

**Applies To:** User

**Acceptance Criteria:**

1. Vertical swipes remain terminal input while the touch keyboard is open. <!-- @impl: web-ui/src/lib/touch-gestures.ts::attachSwipeGestures --> <!-- @test: web-ui/src/__tests__/lib/touch-gestures.test.ts (should call preventDefault and send up arrow) -->
2. After the touch keyboard closes, vertical swipes scroll through terminal history. <!-- @impl: web-ui/src/lib/touch-gestures.ts::attachSwipeGestures --> <!-- @test: web-ui/src/__tests__/lib/touch-gestures.test.ts (scrolls the buffer on vertical swipe when keyboard is closed) -->

**Constraints:**

- The established tap-to-focus keyboard opening remains unchanged.
- Fullscreen wheel routing applies only while the keyboard is closed ([REQ-MOB-017](#req-mob-017-fullscreen-application-touch-scrolling)).

**Priority:** P0

**Dependencies:** [REQ-MOB-012](#req-mob-012-scroll-anchoring-during-keyboard-transitions), [REQ-MOB-005](#req-mob-005-swipe-gestures-send-arrow-keys-or-scroll), [REQ-MOB-017](#req-mob-017-fullscreen-application-touch-scrolling)

**Verification:** Automated: [touch-gestures.test.ts](../../web-ui/src/__tests__/lib/touch-gestures.test.ts)

**Status:** Implemented

---

## Mobile permission and background focus compatibility

### REQ-MOB-013: Mobile input-system platform compatibility

**Intent:** Mobile browsers stack the virtual keyboard above the permission prompt and route swipe-typed text as IME composition events. The input system must apply the permission-specific iframe blur rules below so prompts can be seen, and buffer composition until commit so swipe typing arrives as whole words.

**Applies To:** User

**Acceptance Criteria:**

1. On first use, when the microphone permission state is `prompt` or cannot be determined, the iframe input is blurred (dismissing the keyboard) before requesting permission so the user can see a possible browser prompt. <!-- @impl: web-ui/src/lib/speech-input.ts::getMicPermissionState --> <!-- @impl: web-ui/src/components/FloatingTerminalButtons.tsx::FloatingTerminalButtons --> <!-- @test: web-ui/src/__tests__/components/FloatingTerminalButtons.test.tsx (REQ-MOB-013 AC1: dismisses the mobile keyboard before speech may issue a first prompt when permission state is unknown) -->
2. The floating Paste control blurs iframe input before clipboard read only when permission inspection returns `prompt`; failed/unsupported inspection gives no blur guarantee. Supplemental `setupMobileInput` paste reads directly without this blur. <!-- @impl: web-ui/src/components/FloatingTerminalButtons.tsx::FloatingTerminalButtons --> <!-- @manual -->
3. Swipe-typed text is buffered through the browser's IME composition events and sent only when the IME commits, so partial composition does not reach the terminal as individual keystrokes. <!-- @impl: web-ui/src/lib/terminal-mobile-input.ts::setupMobileInput --> <!-- @manual -->

**Constraints:**

- Permission prompt handling is critical on mobile where the prompt appears behind the virtual keyboard if the iframe still holds focus.

**Priority:** P2

**Dependencies:** [REQ-MOB-001](#req-mob-001-terminal-fully-usable-on-mobile-devices), [REQ-MOB-007](#req-mob-007-voice-input-via-web-speech-api)

**Verification:** Automated: [Permission orchestration](../../web-ui/src/__tests__/components/FloatingTerminalButtons.test.tsx), [speech permissions](../../web-ui/src/__tests__/lib/speech-input.test.ts); Manual: [Clipboard and composition](../../documentation/lanes/terminal-and-ide.md#mobile-platform-checks)

**Status:** Implemented

---

### REQ-MOB-014: Mobile background-surface focus isolation

**Intent:** User-started Vault prewarm must preserve focus in an active mobile terminal.

**Applies To:** User

**Acceptance Criteria:**

1. User-started Vault prewarm while the keyboard is open does not blur terminal input or dismiss the keyboard; no general non-Vault background-surface guarantee is supplied. <!-- @impl: web-ui/src/lib/vault-prewarm.ts::startVaultPrewarm --> <!-- @test: web-ui/src/__tests__/lib/vault-prewarm.test.ts (REQ-MOB-014 / REQ-VAULT-020: vault browser prewarm protocol) -->
2. On-demand Vault prewarm uses a focus-inert hidden document. <!-- @impl: src/lib/vault-view.ts::injectVaultPrewarmFocusGuard --> <!-- @test: src/__tests__/routes/vault-html-direct.test.ts (CF-045: vault-html direct unit tests) -->
3. If the hidden Vault prewarm iframe captures focus, the terminal/input focus is restored. <!-- @impl: web-ui/src/lib/vault-prewarm.ts::startVaultPrewarm --> <!-- @test: web-ui/src/__tests__/lib/vault-prewarm.test.ts (restores prior focus if the hidden prewarm iframe captures parent focus) -->

**Constraints:**

- An open keyboard does not defer preparation explicitly started by the user under [REQ-VAULT-018](vault.md#req-vault-018-vault-control-gating-and-on-demand-prewarm-trigger). [AD84's clean cutover](../../documentation/decisions/README.md#ad84-retain-the-vault-sw-encryption-key-in-memory-neuter-the-proactive-flush-and-open-a-green-vault-button-directly) excludes automatic initial prewarm.

**Priority:** P0

**Dependencies:** [REQ-MOB-002](#req-mob-002-virtual-keyboard-opens-reliably-on-tap)

**Verification:** Automated: [vault-html-direct.test.ts](../../src/__tests__/routes/vault-html-direct.test.ts), [vault-prewarm.test.ts](../../web-ui/src/__tests__/lib/vault-prewarm.test.ts)

**Status:** Implemented

---

### REQ-MOB-015: Virtual keyboard persists across terminal pane focus handoff

**Intent:** On touch devices the virtual-keyboard mode (locked/anchored layout, swipe-as-arrows, keyboard-height padding) is driven by a single shared signal. When several backend-session terminal surfaces are visible in tablet MultiView and focus moves while the keyboard is open, the keyboard must stay open and the newly focused surface must keep keyboard mode without the user dismissing and reopening the keyboard. Classic focus remains among Codeflare outer panes; focus among panes inside a Herdr session belongs to Herdr within one xterm.js surface. Shared keyboard state is torn down only when focus leaves terminal surfaces, not on a MultiView handoff.

**Applies To:** User

**Acceptance Criteria:**

1. Keyboard teardown uses current browser focus to determine whether a terminal input surface still owns it, following the [keyboard-ownership contract](../../documentation/lanes/terminal-and-ide.md#multi-pane-focus-handoff). <!-- @impl: web-ui/src/lib/mobile.ts::isFocusOnTerminalInput --> <!-- @test: web-ui/src/__tests__/lib/mobile.test.ts (reports focus resting on a terminal input iframe) -->
2. When a terminal pane loses focus to a sibling terminal pane, the per-pane focus-loss cleanup does not disable the keyboard overlay or zero the keyboard signals, so the newly focused pane stays in keyboard mode. <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> <!-- @impl: web-ui/src/lib/terminal-mobile-input.ts::releaseKeyboardOnBlur --> <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (useTerminal hook) -->
3. A Samsung back-button keyboard dismiss still zeroes keyboard state, but a pane-to-pane focus handoff does not. <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (Samsung focusout keyboard dismiss (Fix 1) / REQ-MOB-011 (Samsung keyboard state recovery)) -->
4. When focus leaves all terminal surfaces, the shared keyboard overlay and signals are released. Unmount releases them only when the retiring pane owns focus or no terminal input owns focus; a sibling-pane focus handoff preserves them. <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> <!-- @impl: web-ui/src/lib/terminal-mobile-input.ts::setupMobileInput --> <!-- @test: web-ui/src/__tests__/lib/terminal-mobile-input.test.ts (REQ-MOB-015 AC4: preserves shared keyboard state when a sibling pane owns focus) --> <!-- @test: web-ui/src/__tests__/lib/terminal-mobile-input.test.ts (REQ-MOB-015 AC4: retires shared keyboard state when no terminal input owns focus) -->

**Constraints:**

- The discriminator reads live focus state, never a cached value.
- Exit/unmount teardown is owner-aware: it cannot clear a sibling terminal's live keyboard state, and it resets state when no terminal input remains focused.

**Priority:** P1

**Dependencies:** [REQ-MOB-002](#req-mob-002-virtual-keyboard-opens-reliably-on-tap), [REQ-MOB-009](#req-mob-009-visibility-return-recovers-keyboard-state)

**Verification:** Automated: [useTerminal.test.ts](../../web-ui/src/__tests__/hooks/useTerminal.test.ts), [mobile.test.ts](../../web-ui/src/__tests__/lib/mobile.test.ts), [terminal-mobile-input.test.ts](../../web-ui/src/__tests__/lib/terminal-mobile-input.test.ts)

**Status:** Implemented

---
