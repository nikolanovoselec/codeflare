# Session Lifecycle

Container creation, idle detection, auto-sleep, restart, and destroy.

**Domain owner:** Backend (Worker + Container DO)

Test-method and deployed-runtime evidence have distinct scope; see [Lifecycle evidence boundaries](../../documentation/lanes/container.md#lifecycle-evidence-boundaries).

### Key Concepts

- **Session** -- A named, user-owned workspace whose complete non-secret record and shared lifecycle truth are stored in D1 and whose isolated runtime is controlled by one Container Durable Object.
- **Lifecycle generation** -- A D1-assigned start epoch. Delayed work from an older generation cannot mutate or terminate a replacement generation.
- **Observation sequence** -- A strictly increasing, generation-local Durable Object sequence used to reject delayed runtime projections.
- **Unreachable incident** -- A D1-owned transport-failure episode with one identity, first-observed time, and absolute 120-second termination-eligibility deadline.
- **ACTIVE / IDLE** -- Device-local terminal presentation derived from local terminal or Pi Web presence; neither is a persisted backend state.
- **Container** -- A Cloudflare Durable Object instance providing an isolated runtime (PTY, filesystem, network) for one session.
- **sleepAfter** -- The configurable idle timeout after which a container is automatically stopped.
- **Durable Object** -- Cloudflare's stateful compute primitive used to host each container; provides storage, alarms, and WebSocket hibernation.

### Out of Scope

- Multi-user sessions (each session belongs to exactly one user)
- Container customization (base image, resource limits)
- Custom Docker images (all containers use the standard Codeflare image)

### Domain Dependencies

- **Storage** (R2 bucket mount) -- Sessions mount the user's R2 bucket for persistent file storage.
- **Authentication** (user identity) -- Session creation and access require a resolved user identity.
- **Subscription** (session limits) -- Concurrent session counts are enforced per subscription tier.

---

<a id="req-session-001-session-creation-with-name-and-agent-type"></a>
### REQ-SESSION-001: Session creation with complete D1 record

**Intent:** A user can create a named session with an immutable workspace configuration as a complete D1-owned record.

**Applies To:** User

**Acceptance Criteria:**

1. Creation accepts a trimmed name and optional supported AI agent type. <!-- @impl: src/routes/session/crud.ts::CreateSessionBody --> <!-- @test: src/__tests__/routes/session-public-d1.test.ts (AC3/4/5 subsets: Create persists defaults and stopped generation zero; immutable PATCH preserves the row) -->
2. Each session receives a unique valid lowercase alphanumeric ID. <!-- @impl: src/lib/kv-keys.ts::generateSessionId --> <!-- @test: src/__tests__/lib/kv-keys.test.ts (generateSessionId) -->
3. One complete non-secret D1 row durably stores owner, name, configuration, timestamps, lifecycle fencing and runtime projection fields. <!-- @test: src/__tests__/lib/session-authority-outcomes.test.ts (REQ-SESSION-001 AC3 / REQ-SESSION-031 AC1: valid agent and six configured tabs retain complete nonsecret creation data) --> <!-- @impl: src/lib/session-repository.ts::create -->
4. Once created, a session's terminal and workspace stamps do not change through client PATCH or later preference or mode changes. <!-- @test: src/__tests__/routes/session-public-d1.test.ts (AC3/4/5 subsets: Create persists defaults and stopped generation zero; immutable PATCH preserves the row) --> <!-- @test: src/__tests__/routes/session-workspace.test.ts (REQ-IDE-048 AC1: immutable session workspace snapshot) --> <!-- @impl: src/routes/session/crud.ts::UpdateSessionBody --> <!-- @impl: src/routes/session/crud.ts::app -->
5. Creation returns 201 with lifecycle `stopped`, generation zero and an ordered revision; it does not start a container or consume running capacity. <!-- @impl: src/routes/session/crud.ts::toWorkspaceApiSession --> <!-- @impl: src/routes/session/crud.ts::app --> <!-- @impl: src/lib/session-repository.ts::create --> <!-- @test: src/__tests__/routes/session-public-d1.test.ts (AC3/4/5 subsets: Create persists defaults and stopped generation zero; immutable PATCH preserves the row) -->
6. Creation remains rate-limited. <!-- @test: src/__tests__/routes/session-public-d1.test.ts (AC6 subset: route limiter rejects request eleven without creating any invalid session) --> <!-- @impl: src/routes/session/crud.ts::sessionCreateRateLimiter -->
7. Storage quota is checked in SaaS mode. <!-- @test: src/__tests__/routes/session-public-d1.test.ts (AC6 subset: cached SaaS storage above the tier cap denies creation without inserting a row) --> <!-- @impl: src/routes/session/crud.ts::app -->

**Constraints:**

- Secrets remain in their established stores.
- Session records are never written to KV.

**Priority:** P0

**Dependencies:** [REQ-AUTH-005](authentication.md#req-auth-005-three-tier-authorization-middleware)

**Verification:** Automated: [session-public-d1.test.ts](../../src/__tests__/routes/session-public-d1.test.ts), [session-authority-outcomes.test.ts](../../src/__tests__/lib/session-authority-outcomes.test.ts), [kv-keys.test.ts](../../src/__tests__/lib/kv-keys.test.ts)

**Status:** Implemented

---

### REQ-SESSION-002: One container per session (isolation)

**Intent:** Each session maps to exactly one Durable Object container instance, providing full process-level isolation between sessions.

**Applies To:** User

**Acceptance Criteria:**

1. Each session maps to a deterministic, unique container address derived from the user's storage identity and the session ID. <!-- @impl: src/lib/container-helpers.ts::getContainerId --> <!-- @test: src/__tests__/lib/container-id-isolation.test.ts (REQ-SESSION-002: One container per session (isolation)) -->
2. The container address uniquely addresses a single isolated runtime; no two sessions share one. <!-- @impl: src/lib/container-helpers.ts::getContainerId --> <!-- @test: src/__tests__/lib/container-id-isolation.test.ts (REQ-SESSION-002: One container per session (isolation)) -->
3. Different sessions belonging to the same user run in separate containers with separate PTY processes. <!-- @impl: src/container/index.ts::container --> <!-- @test: src/__tests__/lib/container-id-isolation.test.ts (REQ-SESSION-002: One container per session (isolation)) -->
4. A session's container cannot access files, processes, or network state of another session's container. <!-- @impl: src/container/index.ts::container --> <!-- @test: src/__tests__/lib/container-id-isolation.test.ts (REQ-SESSION-002: One container per session (isolation)) -->

**Constraints:**

- The container address derivation must never produce collisions for distinct sessions of the same user.
- The container address is never a fallback or default; validation rejects malformed inputs before container interaction.

**Priority:** P0

**Dependencies:** [REQ-SESSION-001](#req-session-001-session-creation-with-name-and-agent-type)

**Verification:** Automated: [container-id-isolation.test.ts](../../src/__tests__/lib/container-id-isolation.test.ts)

**Status:** Implemented

---

### REQ-SESSION-003: R2 bucket mounted and synced on start

**Intent:** When a container starts, the user's persistent R2 storage is mounted and bidirectionally synced so the workspace contains all previously persisted files.

**Applies To:** User

**Acceptance Criteria:**

1. The user's persistent storage bucket is provisioned if it does not exist. <!-- @impl: src/lib/r2-admin.ts::createBucketIfNotExists --> <!-- @test: src/__tests__/lib/r2-admin.test.ts (createBucketIfNotExists) -->
2. A scoped, bucket-specific credential pair is obtained or created for the user. Direct-storage containers receive the real pair; strict-egress and restricted Operator containers instead receive intentional non-secret placeholders for both R2 credential values, with storage access mediated by Worker-held scoped credentials. <!-- @impl: src/container/container-env.ts::buildEnvVars --> <!-- @test: src/__tests__/routes/container-r2-start.test.ts (REQ-SESSION-003 AC2: scoped R2 token obtained and injected) --> <!-- @test: src/__tests__/container/container-env-llm.test.ts (REQ-ENTERPRISE-016/021: strict egress + Governed Mode leaves CONTAINER_AUTH_TOKEN as the ONLY real secret) --> <!-- @test: src/__tests__/container/container-env.test.ts (REQ-ENTERPRISE-016: emits a NON-SECRET placeholder R2 key when _strictEgress is true (real key never enters the container); no AWS_*) --> <!-- @test: src/__tests__/container/container-env.test.ts (REQ-ENTERPRISE-016: emits the real R2 key verbatim when _strictEgress is falsy (strict-off unchanged); no AWS_*) --> <!-- @test: src/__tests__/container/operator-env.test.ts (emits parent-bound Pi config and no broad credentials or whole-home restore) -->
3. Required initial storage-to-workspace sync must succeed before terminal admission. Failure or the 120-second timeout blocks startup. Isolated unreadable objects follow [REQ-STOR-262](storage.md#req-stor-262-isolated-unreadable-r2-objects). <!-- @impl: entrypoint.sh::initial_sync_from_r2 --> <!-- @manual: Follow the stalled-listing acceptance in the Storage and Sync lane; verify no workspace admission or outbound sync. -->
4. After initial sync, changes are bidirectionally synced on a regular schedule for the container's lifetime (see [REQ-STOR-003](storage.md#req-stor-003-bidirectional-sync-every-15-minutes-with-manual-triggers)). <!-- @impl: entrypoint.sh::start_sync_daemon --> <!-- @test: host/__tests__/entrypoint-bisync-behavior.test.js (runs bisync within one cadence tick of starting (REQ-STOR-003 AC1 / REQ-STOR-002 AC1 / REQ-MEM-004 AC4: cadence trigger)) -->
5. After initial sync, on-demand triggers support bidirectional sync during the container's lifetime. <!-- @impl: entrypoint.sh::start_sync_daemon --> <!-- @test: host/__tests__/entrypoint-bisync-behavior.test.js (SIGUSR1 interrupts the cadence sleep and triggers bisync immediately (REQ-STOR-003 AC2 / REQ-STOR-015 AC5 / REQ-MEM-004 AC4: SIGUSR1 trigger)) -->
6. A final sync runs on shutdown. <!-- @impl: entrypoint.sh::bisync_with_r2 --> <!-- @test: host/__tests__/entrypoint-shutdown.test.js (REQ-OPS-010: Graceful container shutdown preserves data) -->
7. New buckets are seeded with getting-started docs and agent configs matching the user's session mode. <!-- @impl: src/routes/container/lifecycle-init.ts::ensureBucketAndSeed --> <!-- @impl: src/lib/r2-seed.ts::reconcileAgentConfigs --> <!-- @impl: src/lib/r2-seed.ts::seedGettingStartedDocs --> <!-- @test: src/__tests__/routes/container-lifecycle-helpers.test.ts (REQ-STOR-009: seeds getting-started docs and sets the gettingStartedSeeded marker when newly created) --> <!-- @test: src/__tests__/lib/r2-seed.test.ts (seeds only missing docs when overwrite=false) --> <!-- @test: src/__tests__/lib/r2-seed-mode.test.ts (REQ-STOR-010 AC2/AC3/AC4: real mode reconciliation overwrites variants, removes out-of-mode configs, and retains user bytes) -->

**Constraints:**

- The master Cloudflare API token never enters the container. Without a complete scoped pair, direct storage leaves sync unavailable rather than using deployment credentials. <!-- @impl: src/container/container-env.ts::buildEnvVars --> <!-- @impl: entrypoint.sh::create_rclone_config --> <!-- @test: src/__tests__/container/container-env.test.ts (REQ-SESSION-003 AC2: an incomplete scoped R2 pair never uses deployment credentials (%s, %s)) -->
- Scoped credentials are cached durably (optionally encrypted at rest) and verified before reuse.

**Priority:** P0

**Dependencies:** [REQ-SESSION-002](#req-session-002-one-container-per-session-isolation)

**Verification:** Automated: [r2-admin.test.ts](../../src/__tests__/lib/r2-admin.test.ts), [container-r2-start.test.ts](../../src/__tests__/routes/container-r2-start.test.ts), [entrypoint-shutdown.test.js](../../host/__tests__/entrypoint-shutdown.test.js), [entrypoint-bisync-behavior.test.js](../../host/__tests__/entrypoint-bisync-behavior.test.js), [container-env-llm.test.ts](../../src/__tests__/container/container-env-llm.test.ts), [container-env.test.ts](../../src/__tests__/container/container-env.test.ts), [operator-env.test.ts](../../src/__tests__/container/operator-env.test.ts), [container-lifecycle-helpers.test.ts](../../src/__tests__/routes/container-lifecycle-helpers.test.ts), [r2-seed.test.ts](../../src/__tests__/lib/r2-seed.test.ts), [r2-seed-mode.test.ts](../../src/__tests__/lib/r2-seed-mode.test.ts); Manual: [Initial-sync timeout check](../../documentation/lanes/storage-and-sync.md#req-stor-004-startup-restore-acceptance)

**Status:** Implemented

---

### REQ-SESSION-004: Idle containers sleep after configurable timeout

**Intent:** Containers that receive no user input for a configurable duration are automatically stopped to conserve resources and reduce cost.

**Applies To:** User

**Acceptance Criteria:**

1. New configurable idle timeouts are 1h, 2h, 4h, 8h and 12h. <!-- @test: src/__tests__/container-metrics.test.ts (REQ-SESSION-004: %s stays alive until its configured idle deadline and then requests SIGTERM) --> <!-- @impl: src/container/container-metrics.ts::collectMetrics --> <!-- @test: web-ui/src/__tests__/components/settings/SessionSection.test.tsx (offers exactly five enabled presets and submits the selected 12h value) -->
2. All tiers default to a one-hour idle timeout when no preference is saved. A saved duration takes precedence. <!-- @impl: src/routes/container/lifecycle-validation.ts::resolveEffectiveSleepAfter --> <!-- @test: src/__tests__/routes/container-r2-start.test.ts (REQ-SESSION-014 AC2: %s Start (Enterprise=%s, saved=%s) forwards %s) -->
3. The idle timer resets for classified terminal input and for each client-to-server Browser IDE frame; reconnections and server-to-client output do not reset it. <!-- @impl: src/container/container-metrics.ts::collectMetrics --> <!-- @impl: host/src/vscode-proxy.ts::bridgeVscodeClientMessages --> <!-- @test: host/__tests__/session-wire-protocol.test.js (forwards ${name} unchanged and advances real lastInputAt) --> <!-- @test: host/__tests__/session-wire-protocol.test.js (REQ-SESSION-004 AC3: output and reconnect preserve the last genuine input timestamp) --> <!-- @test: host/__tests__/openvscode-proxy.test.js (REQ-IDE-004: advances the idle policy lastInputAt for every client-to-server frame) -->
4. Idle expiry stops an ordinary container. For a Hermes-eligible session it requests queued Stop; the same bounded best-effort save and consolidation apply as for manual Stop. <!-- @impl: src/container/container-metrics.ts::collectMetrics --> <!-- @test: src/__tests__/container-metrics.test.ts (REQ-SESSION-004: %s stays alive until its configured idle deadline and then requests SIGTERM) --> <!-- @test: src/__tests__/container-metrics.test.ts (REQ-SESSION-004/034: valid input enforces its 1h deadline with %s startup timing) --> <!-- @test: src/__tests__/lib/session-d1-lifecycle.test.ts (REQ-SESSION-022 AC4: a recovered session still enforces idle policy on the same tick) --> <!-- @test: src/__tests__/routes/session-shutdown.test.ts (REQ-SESSION-043: %s Stop shares one save, consolidation and exit with the other trigger) --> <!-- @test: src/__tests__/routes/session-shutdown.test.ts (REQ-SESSION-043: idle Stop retries a refused final save within the original shutdown) -->
5. The Host expires disconnected PTYs, including secondary tabs, on a separate [safety timer](../../documentation/decisions/README.md#ad47-pty-keepalive-as-safety-net-only-not-the-idle-policy) no shorter than the maximum idle timeout, except for the managed Classic Pi primary. <!-- @impl: host/src/session.ts::Session --> <!-- @test: host/__tests__/session-idle-timeout.test.js (REQ-SESSION-004 AC4: PTY safety net respects the maximum idle preset) -->
6. The platform-level idle timer is inert during normal idle enforcement; the configured per-container policy is authoritative. <!-- @impl: src/container/container-metrics.ts::collectMetrics --> <!-- @manual -->
7. Admins can always change their own idle timeout; non-subscribed users have the dropdown disabled. <!-- @impl: web-ui/src/components/SettingsPanel.tsx::canChangeSleepAfter --> <!-- @impl: web-ui/src/components/settings/SessionSection.tsx::SessionSection --> <!-- @test: web-ui/src/__tests__/components/SettingsPanel.test.tsx (REQ-SESSION-004 AC7 / REQ-SESSION-014 AC3: disables auto-sleep for a non-admin without an active plan) --> <!-- @test: web-ui/src/__tests__/components/SettingsPanel.test.tsx (lets an administrator change auto-sleep even when the account tier is free) --> <!-- @test: web-ui/src/__tests__/components/settings/SessionSection.test.tsx (REQ-SESSION-004 AC6: idle-timeout dropdown gating) -->

**Constraints:**

- The [managed Classic Pi primary](agents.md#req-agent-311-vibe-to-code-switch-recovery) stays with the running workspace across terminal disconnects without recording input or delaying Stop. <!-- @impl: host/src/server.ts::managedPiPrimary --> <!-- @impl: host/src/session.ts::Session --> <!-- @test: host/__tests__/session-idle-timeout.test.js (REQ-AGENT-311 AC5: Code remains available after an adopted primary spends twelve hours in Vibe) -->
- The idle timeout is validated server-side against the supported value set.
- The preference survives container-orchestration resets; the storage shape is preserved for backwards compatibility with existing sessions.
- Idle detection MUST NOT rely on the platform's built-in inactivity timer.
- Eligible sessions follow [REQ-SESSION-043](#req-session-043-queued-graceful-shutdown-and-memory-recovery) for graceful idle Stop.

**Priority:** P0

**Dependencies:** [REQ-SESSION-005](#req-session-005-input-based-idle-detection)

**Verification:** Automated: [session-d1-lifecycle.test.ts](../../src/__tests__/lib/session-d1-lifecycle.test.ts), [container-metrics.test.ts](../../src/__tests__/container-metrics.test.ts), [session-sleep-timeout.test.ts](../../src/__tests__/routes/session-sleep-timeout.test.ts), [Queued idle Stop](../../src/__tests__/routes/session-shutdown.test.ts), [container-r2-start.test.ts](../../src/__tests__/routes/container-r2-start.test.ts), [session-idle-timeout.test.js](../../host/__tests__/session-idle-timeout.test.js), [session-wire-protocol.test.js](../../host/__tests__/session-wire-protocol.test.js), [openvscode-proxy.test.js](../../host/__tests__/openvscode-proxy.test.js), [SessionSection.test.tsx](../../web-ui/src/__tests__/components/settings/SessionSection.test.tsx), [Settings entitlement](../../web-ui/src/__tests__/components/SettingsPanel.test.tsx); Manual: [Session policy and preference record acceptance](../../documentation/lanes/container.md#session-policy-and-preference-record-acceptance)

**Status:** Implemented

---

### REQ-SESSION-005: Input-based idle detection

**Intent:** Idle detection uses classified Terminal, Browser IDE, and Chat input, not connection presence or server output.

**Applies To:** User

**Acceptance Criteria:**

1. The host tracks one last-input timestamp shared by Terminal, Browser IDE, and Chat input. <!-- @impl: host/src/activity-tracker.ts::createActivityTracker --> <!-- @impl: host/src/vscode-proxy.ts::bridgeVscodeClientMessages --> <!-- @impl: host/src/server.ts::createServerState --> <!-- @impl: host/src/server.ts::piWeb --> <!-- @impl: host/src/upgrade-dispatcher.ts::handleVscodeUpgrade --> <!-- @manual: documentation/lanes/container.md#shared-input-clock-acceptance -->
2. User-input classification uses a whitelist: printable characters, control keys, arrow keys, function keys, Alt+key, and mouse clicks count as input. <!-- @impl: host/src/session.ts::containsUserInput --> <!-- @impl: host/src/session.ts::write --> <!-- @test: host/__tests__/session-wire-protocol.test.js (forwards ${name} unchanged and advances real lastInputAt) -->
3. Terminal protocol responses (cursor-position reports, OSC color queries, mouse movement, device-attribute reports) do not count as input. <!-- @impl: host/src/session.ts::containsUserInput --> <!-- @test: host/__tests__/session-wire-protocol.test.js (handles ${name} PTY bytes without changing real lastInputAt) -->
4. Only 7-bit CPR (two nonempty decimal fields), OSC 10/11/12 (BEL/ESC-free payload; BEL or ESC-backslash terminator), and DA1 (CSI `?`, zero or more digits/semicolons, `c`) are stripped before PTY writes. DA2 and focus reports remain forwarded non-input; classification is separate. <!-- @impl: host/src/session.ts::stripTerminalResponses --> <!-- @impl: host/src/session.ts::write --> <!-- @test: host/__tests__/session-wire-protocol.test.js (filters mixed ${name} while advancing real lastInputAt) -->
5. Idle detection reads the authoritative host timestamp, which advances for classified Terminal input, client-to-server Browser IDE frames, and accepted Chat input. Background processes and server output cannot reset it. <!-- @impl: host/src/pi-web-proxy.ts::createPiWebProxy --> <!-- @test: scripts/ci/smoke-pi-web-host-handoff.mjs (qualify) --> <!-- @impl: src/container/container-metrics.ts::collectMetrics --> <!-- @impl: host/src/vscode-proxy.ts::bridgeVscodeClientMessages --> <!-- @manual: documentation/lanes/container.md#shared-input-clock-acceptance -->

**Constraints:**

- If no input is ever received, idle time is measured from a valid durable container-start reference.
- A container with an open terminal but no typing stops after the configured idle timeout has elapsed from that reference.

**Priority:** P0

**Dependencies:** None.

**Verification:** Automated: [openvscode-proxy.test.js](../../host/__tests__/openvscode-proxy.test.js), [session-wire-protocol.test.js](../../host/__tests__/session-wire-protocol.test.js), [container-metrics.test.ts](../../src/__tests__/container-metrics.test.ts), [Chat activity smoke](../../scripts/ci/smoke-pi-web-host-handoff.mjs); Manual: [Shared input clock acceptance](../../documentation/lanes/container.md#shared-input-clock-acceptance)

**Status:** Implemented

---

<a id="req-session-006-user-can-stop-restart-and-delete-sessions"></a>
### REQ-SESSION-006: User can start, stop, restart and delete sessions

**Intent:** Explicit lifecycle mutations are ordered by D1 authority and preserve graceful process control.

**Applies To:** User

**Acceptance Criteria:**

1. An accepted Start advances only the generation it was admitted against and writes `starting` in D1 before launch. The Durable Object uses the resulting claim for both launch and startup completion; a delayed Start cannot adopt a newer claim. <!-- @impl: src/container/index.ts::startSession --> <!-- @test: src/__tests__/lib/session-authority-outcomes.test.ts (REQ-SESSION-018 AC2: a delayed Start cannot claim a later stopped generation) --> <!-- @impl: src/routes/container/lifecycle.ts::startOrRestartContainer --> <!-- @impl: src/lib/session-repository.ts::start --> <!-- @impl: src/container/container-lifecycle.ts::onStart --> <!-- @test: src/__tests__/lib/session-authority-outcomes.test.ts (REQ-SESSION-018 AC4 / REQ-SESSION-028 AC4: retained stopped row restarts and Delete fences late writers) -->
2. New Start admission fails closed when D1 authority is unavailable, a termination intent is outstanding, or capacity validation rejects it. An idempotent already-running response does not launch a process or allocate another generation. <!-- @impl: src/routes/container/lifecycle.ts::startOrRestartContainer --> <!-- @impl: src/routes/container/lifecycle-validation.ts::validateSessionAndCheckLimits --> <!-- @impl: src/lib/session-repository.ts::start --> <!-- @test: src/__tests__/lib/session-authority-outcomes.test.ts (AC5: unavailable D1 rejects admission without changing durable authority) --> <!-- @test: src/__tests__/lib/session-authority-outcomes.test.ts (AC1/2: %s denies another Start at cap without counting another owner) -->
3. Stop claims `stopping` for the current generation. Before graceful destruction, Stop cancels and awaits pending startup; timeout leaves `stopping` retryable. Only generation-fenced positive monitor evidence or confirmed destruction releases ownership. <!-- @impl: src/container/index.ts::quiesceSessionStart --> <!-- @test: src/__tests__/container/session-stop.test.ts (quiesces a late native launch before %s can release ownership) --> <!-- @test: src/__tests__/container/session-stop.test.ts (keeps ownership when the pending startup has not settled by the shutdown check) --> <!-- @impl: src/routes/session/lifecycle.ts::app --> <!-- @test: src/__tests__/routes/session-stop-delete.test.ts (returns failure and preserves retryable state when destruction is unconfirmed) --> <!-- @test: src/__tests__/routes/session.test.ts (REQ-SESSION-035: old stopping remains owner-scoped and retains managed-mutation ownership without exit evidence) -->
4. Restart preserves the same D1 session row, workspace and storage identity while applying current preferences in a new generation. <!-- @impl: src/routes/container/lifecycle.ts::startOrRestartContainer --> <!-- @impl: src/lib/session-repository.ts::start --> <!-- @test: src/__tests__/routes/container-lifecycle.test.ts (REQ-SESSION-006 AC4: restart applies changed sync preference to the same retained workspace) -->
5. Delete gracefully stops the captured generation only if active. It removes only its confirmed-stopped D1 row; ordinary Delete reports a conflict if none qualifies. Delayed writers cannot recreate it. [Queued Hermes Delete](#req-session-043-queued-graceful-shutdown-and-memory-recovery) completes after confirmed graceful native exit, even if save or consolidation is unconfirmed. <!-- @test: src/__tests__/routes/session-shutdown.test.ts (REQ-SESSION-043: Delete without a usable snapshot waits for native exit) --> <!-- @impl: src/container/session-shutdown-queue.ts::advanceShutdownQueue --> <!-- @test: src/__tests__/routes/session-shutdown.test.ts (REQ-SESSION-043: %s after definitive Hermes startup disable completes ordinary teardown and releases the queue) --> <!-- @test: src/__tests__/routes/session-shutdown.test.ts (REQ-SESSION-043: retains an accepted Delete through finishing and removes the row only after confirmed exit) --> <!-- @impl: src/routes/session/crud.ts::app --> <!-- @impl: src/container/container-lifecycle.ts::stopSession --> <!-- @impl: src/lib/session-repository.ts::deleteConfirmed --> <!-- @impl: src/lib/session-repository.ts::project --> <!-- @test: src/__tests__/lib/session-authority-outcomes.test.ts (REQ-SESSION-018 AC4 / REQ-SESSION-028 AC4: retained stopped row restarts and Delete fences late writers) --> <!-- @test: src/__tests__/routes/session-stop-delete.test.ts (deletes a running session only after its DO confirms exit) --> <!-- @test: src/__tests__/routes/session-stop-delete.test.ts (deletes an already stopped session without requesting another native destruction) --> <!-- @test: src/__tests__/routes/session-stop-delete.test.ts (REQ-SESSION-006 AC5: a delayed Delete preserves a newer stopped generation) --> <!-- @test: src/__tests__/routes/session-shutdown.test.ts (REQ-SESSION-006 AC5: Delete after concurrent Stop confirms exit (%s)) --> <!-- @impl: src/routes/session/shutdown.ts::maybeQueueShutdown -->
6. Failed or ambiguous destruction retains retryable authoritative state and does not report stopped or deleted. <!-- @impl: src/routes/session/crud.ts::app --> <!-- @impl: src/container/container-lifecycle.ts::stopSession --> <!-- @test: src/__tests__/container/session-stop.test.ts (retains stopping when D1 confirmation fails and completes after recovery with a new coordinator) --> <!-- @test: src/__tests__/container/session-stop.test.ts (keeps an unconfirmed destruction stopping and lets the owner retry it) -->
7. Dispose of mounted workspace state only after authoritative exit confirmation or successful deletion. Stop requires stopped evidence for its original generation, strictly newer than its request revision and accepted by current-row ordering (catalog-confirmed equality allowed). Otherwise retain ownership, including for replacements. <!-- @impl: web-ui/src/stores/session.ts::stopSession --> <!-- @impl: web-ui/src/stores/session.ts::deleteSession --> <!-- @test: web-ui/src/__tests__/components/Dashboard.shutdown.test.tsx (REQ-SESSION-043: settled stop releases terminal state through %s after confirmed exit) --> <!-- @impl: web-ui/src/stores/session-polling.ts::refreshSessionStatusesOnce --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (REQ-SESSION-006 AC7 / SESSION-012 AC3 / TERM-045 AC6: 4503 is transport evidence, not session authority) --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (REQ-SESSION-006 AC7: Stop retains mounted workspace on %s until newer current-generation exit) --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (REQ-SESSION-006 AC7: an in-flight old Stop cannot dispose a newly accepted generation workspace) --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (REQ-SESSION-006 AC7: Stop confirms an exit already accepted by catalog refresh without timing out) -->

**Constraints:**

- Submitting Stop, Delete, or Kill for the current session from its dropdown dismisses the action menu and picker and returns to Dashboard immediately, without waiting for shutdown or changing the rules for workspace disposal. <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (REQ-SESSION-006: dropdown %s returns to Dashboard before the request settles) --> <!-- @impl: web-ui/src/components/SessionDropdown.tsx::SessionDropdown -->
- Existing final agent-event drain, final sync, teardown ceilings and storage durability remain unchanged.

**Priority:** P0

**Dependencies:** [REQ-SESSION-001](#req-session-001-session-creation-with-complete-d1-record), [REQ-SESSION-002](#req-session-002-one-container-per-session-isolation)

**Verification:** Automated: [queued shutdown routes](../../src/__tests__/routes/session-shutdown.test.ts), [Dashboard settlement](../../web-ui/src/__tests__/components/Dashboard.shutdown.test.tsx), [in-session shutdown navigation](../../web-ui/src/__tests__/components/Layout.test.tsx), [session-authority-outcomes.test.ts](../../src/__tests__/lib/session-authority-outcomes.test.ts), [container-lifecycle.test.ts](../../src/__tests__/routes/container-lifecycle.test.ts), [session-stop.test.ts](../../src/__tests__/container/session-stop.test.ts), [session.test.ts](../../web-ui/src/__tests__/stores/session.test.ts), [session-stop-delete.test.ts](../../src/__tests__/routes/session-stop-delete.test.ts)

**Status:** Implemented

---

### REQ-SESSION-041: Stop recovery controls and local attempt fencing

**Intent:** Users can retry an uncertain Stop without deleting their session or submitting duplicate local attempts.

**Applies To:** User

**Acceptance Criteria:**

1. Dashboard and session-dropdown actions offer non-deleting Retry Stop for persisted `stopping` without active shutdown progress, and Stop for `unreachable`. <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @impl: web-ui/src/components/SessionDropdown.tsx::SessionDropdown --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-SESSION-035: offers non-deleting Stop recovery for a persisted %s dashboard session) --> <!-- @test: web-ui/src/__tests__/components/SessionDropdown.test.tsx (REQ-SESSION-035: offers non-deleting Stop recovery for a persisted %s session) -->
2. An active local Stop attempt suppresses duplicate submissions; failure or polling cancellation releases the attempt so a retained session can retry. <!-- @impl: web-ui/src/stores/session.ts::stopSession --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (REQ-SESSION-035: suppresses duplicate local Stop submissions until the first attempt finishes) --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (REQ-SESSION-035: a failed Stop leaves retry available and retry completes the same session) --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (REQ-SESSION-006: a failed Delete during Stop polling leaves Retry Stop usable) -->

3. After Kill confirms exit and a replacement starts, the superseded Stop cannot block another Stop, confirm its exit, or clear its pending attempt. <!-- @impl: web-ui/src/stores/session.ts::stopSession --> <!-- @test: web-ui/src/__tests__/stores/session-kill.test.ts (stops the replacement while the superseded Stop response is pending) -->

**Constraints:** Existing final agent-event drain, final sync, teardown ceilings and storage durability remain unchanged.

**Priority:** P0

**Dependencies:** [REQ-SESSION-006](#req-session-006-user-can-start-stop-restart-and-delete-sessions), [REQ-SESSION-001](#req-session-001-session-creation-with-complete-d1-record), [REQ-SESSION-002](#req-session-002-one-container-per-session-isolation)

**Verification:** Automated: [Dashboard.test.tsx](../../web-ui/src/__tests__/components/Dashboard.test.tsx), [SessionDropdown.test.tsx](../../web-ui/src/__tests__/components/SessionDropdown.test.tsx), [session.test.ts](../../web-ui/src/__tests__/stores/session.test.ts), [session-kill.test.ts](../../web-ui/src/__tests__/stores/session-kill.test.ts)

**Status:** Implemented

---

### REQ-SESSION-043: Queued graceful shutdown and memory recovery

**Intent:** Serialize graceful shutdowns that share a memory bucket without losing the saved session when consolidation fails.

**Applies To:** User

**Acceptance Criteria:**

1. Stop and Delete run in accepted order per user, independently of other users. The queue survives browser loss and deduplicates repeat actions for the same generation. After confirmed writer exit, advance to the next eligible request, never before. <!-- @impl: src/container/session-shutdown-queue.ts::advanceShutdownQueue --> <!-- @test: src/__tests__/routes/session-shutdown.test.ts (REQ-SESSION-043: accepts overlapping Stop/Delete in owner order across client reload without duplicating a generation or blocking another owner (workspace sync %s)) --> <!-- @test: src/__tests__/routes/session-shutdown.test.ts (REQ-SESSION-043: a Host that never responds reaches the merge observation deadline) -->
2. At the queue head, close the terminal and fence new Terminal and Pi Chat work before retiring the writer. Wait for sync readiness before draining Pi and saving. After best-effort save, consolidate only a validated snapshot. <!-- @impl: host/src/request-router.ts::createRequestHandler --> <!-- @impl: entrypoint.sh::start_sync_daemon --> <!-- @test: host/__tests__/final-sync-endpoint.test.js (REQ-SESSION-043: authenticated final sync observes the launch outcome) --> <!-- @test: host/__tests__/entrypoint-bisync-behavior.test.js (REQ-SESSION-043: the published sync daemon PID accepts a final sync signal) --> <!-- @test: host/__tests__/entrypoint-bisync-behavior.test.js (REQ-SESSION-043: a sync signal just before the cadence wait starts a manual cycle) --> <!-- @impl: src/container/hermes-shutdown.ts::mergeAfterFinalSave --> <!-- @test: src/__tests__/routes/session-shutdown.test.ts (REQ-SESSION-043: fences terminal and browser ingress before merge but preserves existing native authority until formal teardown) --> <!-- @test: src/__tests__/routes/session-shutdown.test.ts (REQ-SESSION-043: unconfirmed final sync (%s) uses the saved snapshot without replay) -->
3. A failed, timed-out, or skipped merge does not grant a receipt. After confirmed graceful exit, Stop keeps the card and explicit Delete removes it. The saved snapshot stays subject to normal retention. Kill does not complete a Delete. <!-- @test: src/__tests__/routes/session-shutdown.test.ts (REQ-SESSION-043: Delete without a usable snapshot waits for native exit) --> <!-- @test: src/__tests__/routes/session-shutdown.test.ts (REQ-SESSION-043: Delete with a lost merge response waits for native exit) --> <!-- @impl: src/container/session-shutdown-queue.ts::advanceShutdownQueue --> <!-- @impl: web-ui/src/components/SessionStatCard.tsx::SessionStatCard --> <!-- @test: src/__tests__/routes/session-shutdown.test.ts (REQ-SESSION-043: retains a failed Stop after exit and advances the queue) --> <!-- @test: web-ui/src/__tests__/components/Dashboard.shutdown.test.tsx (REQ-SESSION-043: an accepted Delete retains the card through merge failure and finishing until the server removes it) --> <!-- @test: src/__tests__/routes/session-shutdown.test.ts (REQ-SESSION-043: unconfirmed master transfer (%s) retains the stopped card and releases the queue only after exit) --> <!-- @test: src/__tests__/routes/session-shutdown.test.ts (REQ-SESSION-043: Kill during pending teardown preserves the saved merge retry) -->
4. Selecting a stopped recovery card resumes the session outside Retry, managed updates, and MultiView selection. Headless Retry uses the same queue and survives reload and repeated failures. Resume fences old attempts from the new generation. <!-- @impl: src/container/index.ts::retrySavedHermes --> <!-- @impl: web-ui/src/components/SessionStatCard.tsx::SessionStatCard --> <!-- @test: src/__tests__/routes/session-shutdown.test.ts (REQ-SESSION-043: Retry launches only the headless runtime with the same confirmed snapshot (%s)) --> <!-- @test: web-ui/src/__tests__/components/Dashboard.shutdown.test.tsx (REQ-SESSION-043: keeps separate Retry and Resume actions after reload and repeated merge failures without opening a terminal for Retry) --> <!-- @test: web-ui/src/__tests__/components/Dashboard.shutdown.test.tsx (REQ-SESSION-043: late retry failure from the prior generation does not overwrite a resumed session) -->
5. Both card surfaces follow authoritative shutdown phases and final Stop or Delete outcomes without reloading. <!-- @impl: src/lib/session-shutdown.ts::shutdownProjection --> <!-- @impl: web-ui/src/components/SessionStatCard.tsx::SessionStatCard --> <!-- @test: web-ui/src/__tests__/components/Dashboard.shutdown.test.tsx (REQ-SESSION-043: renders durable shutdown phases on the card without inventing progress or exit) --> <!-- @impl: web-ui/src/stores/session-polling.ts::refreshAfterShutdownAccepted --> <!-- @test: web-ui/src/__tests__/components/Dashboard.shutdown.test.tsx (REQ-SESSION-043: accepted %s advances both card surfaces without reload or manual refresh) --> <!-- @test: web-ui/src/__tests__/components/Dashboard.shutdown.test.tsx (REQ-SESSION-043: accepted Delete resumes fast confirmation after the tab was hidden) --> <!-- @test: web-ui/src/__tests__/components/Dashboard.shutdown.test.tsx (REQ-SESSION-043: an open observer dropdown follows remote %s without a reload) --> <!-- @test: web-ui/src/__tests__/components/Dashboard.shutdown.test.tsx (REQ-SESSION-043: both cards show %s without dismissing terminal Ready) -->
6. Kill bypasses the queue and revokes queued or active work without waiting for inference. It does not do final sync, implicitly delete the session or undo uploads R2 already accepted. <!-- @impl: src/container/index.ts::killSession --> <!-- @test: src/__tests__/routes/session-shutdown.test.ts (REQ-SESSION-043: Kill removes queued Delete work immediately without a final save or implicit deletion) --> <!-- @test: src/__tests__/routes/session-shutdown.test.ts (REQ-SESSION-043: Kill during inference retains the session, rejects a late receipt and allows the next writer only after exit) -->
7. At default text size, the card retains the running card's bounds in the same Dashboard slot and viewport across active shutdown and ordinary stopped states. <!-- @manual: documentation/lanes/container.md#shutdown-card-layout-acceptance -->

**Constraints:**

- Retry reuses the pinned snapshot. Without a pin, a confirmed final save permits validating and binding the saved copy. <!-- @impl: src/container/index.ts::retrySavedHermes --> <!-- @test: src/__tests__/routes/session-shutdown.test.ts (REQ-SESSION-043: stops a confirmed save without a trustworthy baseline but never infers a merge or deletes it) -->
- At Retry admission, confirmed non-retention returns `409`. If the store is retained but the checkpoint is unconfirmed, `409` directs the user to Resume. <!-- @impl: src/routes/session/lifecycle.ts::app.post --> <!-- @test: src/__tests__/routes/session-shutdown.test.ts (REQ-SESSION-043: an evicted snapshot cannot start Retry (already queued %s)) --> <!-- @test: src/__tests__/routes/session-shutdown.test.ts (REQ-SESSION-043: a confirmed unexpected exit before Stop retains memory recovery (%s)) -->

- Fence passive Pi Chat admission and delivery too. <!-- @impl: src/container/index.ts::forwardPiWebRead --> <!-- @impl: src/container/index.ts::admitsPiWeb --> <!-- @test: src/__tests__/container/terminal-ws-relay.test.ts (rejects a passive Chat app read when graceful shutdown begins %s) -->
- Delete rechecks queue eligibility when the same session generation recovers before a fallback Stop can be claimed. <!-- @impl: src/routes/session/crud.ts::app --> <!-- @impl: src/lib/session-repository.ts::claimStop --> <!-- @test: src/__tests__/routes/session-shutdown.test.ts (REQ-SESSION-043: Delete requeues a recovered session and retries a refused save) -->
- Final save allows up to three retries within one three-minute budget. Unconfirmed Pi transcript release or exit is advisory for Hermes. When final save is unconfirmed, use the validated R2 snapshot; if unavailable, finish shutdown without claiming consolidation. Final-save confirmation and merge results are recorded separately. <!-- @impl: src/container/hermes-shutdown.ts::mergeAfterFinalSave --> <!-- @impl: host/src/request-router.ts::createRequestHandler --> <!-- @test: host/__tests__/hermes-shutdown-inference.test.js (REQ-SESSION-043: bounded final-save retries fall back to a durable snapshot, not another save) --> <!-- @test: src/__tests__/routes/session-shutdown.test.ts (REQ-SESSION-043: an expired save failure releases the queue without replay or implied Delete) -->
- Dispatch and Host writes stop at the merge deadline. Only an already-dispatched reply may settle during five seconds of observation grace, subject to cancellation and a [verified receipt for the exact saved snapshot](memory.md#req-mem-044-consolidate-hermes-on-graceful-shutdown). <!-- @impl: src/container/index.ts::runHermesMerge --> <!-- @test: src/__tests__/routes/session-shutdown.test.ts (REQ-SESSION-043: readback grace requires a verified receipt (%s, cutoff: %s)) -->
- Persist a fixed stage and reason for failed Stop or Retry on its generation. Preserve an observed Host code; distinguish coordinator, queue, and Host failures. <!-- @impl: src/container/index.ts::retrySavedHermes --> <!-- @test: src/__tests__/routes/session-shutdown.test.ts (REQ-SESSION-043: a Host that never responds reaches the merge observation deadline) --> <!-- @test: src/__tests__/routes/session-shutdown.test.ts (REQ-SESSION-043: unpinned Retry after confirmed save retains recovery (%s)) -->
- Keep the diagnostic internal and emit a Cloudflare structured event keyed by session ID, current attempt generation, and shutdown intent when the failure settles. Do not expose diagnostic codes or raw errors in owner-facing API responses, including action acknowledgements and errors. An accepted Retry clears the previous internal diagnostic. <!-- @test: src/__tests__/routes/session-shutdown.test.ts (REQ-SESSION-043: Stop preserves a classified verifier failure internally without exposing it in owner status) --> <!-- @impl: src/lib/session-shutdown.ts::shutdownProjection --> <!-- @impl: src/lib/session-repository.ts::logHermesFailure --> <!-- @impl: src/container/session-shutdown-queue.ts::acceptShutdown --> <!-- @test: src/__tests__/routes/session-shutdown.test.ts (REQ-SESSION-043: logs the settled diagnostic without exposing it to owner reads, then clears it on Retry (%s)) -->
- [REQ-SESSION-045](#req-session-045-shutdown-card-presentation) owns card presentation.
- Delete from the stopped recovery card without consolidation removes only the observed stopped, failed recovery session. Stale revisions and active or uncertain work are rejected; no retry, merge, or R2 removal runs. <!-- @impl: src/routes/session/crud.ts::app --> <!-- @impl: src/lib/session-repository.ts::deleteAfterShutdown --> <!-- @test: src/__tests__/routes/session-shutdown.test.ts (REQ-SESSION-043: confirmed recovery Delete removes only the observed stopped session without merging) -->
- Advanced direct-layout launches across deployment modes qualify with either sync setting; unenrolled runtimes keep ordinary Stop/Delete until relaunch. <!-- @impl: src/container/index.ts::launchSession --> <!-- @impl: src/container/index.ts::canQueueHermesShutdown --> <!-- @test: src/__tests__/container/session-stop.test.ts (REQ-SESSION-043: relaunch enrolls a workspace-sync-off predecessor for Hermes shutdown (%s)) --> <!-- @test: src/__tests__/routes/session-shutdown.test.ts (REQ-SESSION-043: a running predecessor without a direct generation keeps ordinary %s) -->
- When consolidation is enabled, relaunch gives a confirmed pre-baseline non-Enterprise direct store with no saved baseline an empty baseline for normal consolidation without replacing its memory. <!-- @impl: entrypoint.sh::configure_pi_hermes_memory --> <!-- @test: host/__tests__/entrypoint-rclone-filters.test.js (REQ-SESSION-043: restore preserves memory and seeds a baseline only for proven legacy) --> <!-- @test: host/__tests__/entrypoint-rclone-filters.test.js (REQ-SESSION-043: legacy import survives a warm restart and merges after a confirmed save) --> <!-- @manual: documentation/lanes/vault.md#hermes-shutdown-storage-acceptance -->
- During pending legacy recovery, warm restart can recover missing local memory from a complete R2 store but refuses a conflicting session marker. Keeping a verified provisional baseline separately requires an independent exact-key check confirming R2 baseline absence. <!-- @impl: entrypoint.sh::transfer_pi_hermes_memory --> <!-- @test: host/__tests__/entrypoint-rclone-filters.test.js (REQ-SESSION-043: legacy import survives a warm restart and merges after a confirmed save) -->
- A successful scoped upload or restore of the R2 baseline ends pending legacy recovery. <!-- @impl: entrypoint.sh::persist_pi_hermes_memory --> <!-- @impl: entrypoint.sh::transfer_pi_hermes_memory --> <!-- @test: host/__tests__/entrypoint-rclone-filters.test.js (REQ-SESSION-043: restoring a saved legacy baseline retires pending recovery) --> <!-- @test: host/__tests__/entrypoint-rclone-filters.test.js (REQ-SESSION-043: legacy import survives a warm restart and merges after a confirmed save) -->
- A confirmed, current-generation legacy save-only acknowledgement from an older Host allows Stop or Delete to finish without merge or Retry. <!-- @impl: host/src/hermes-shutdown-runtime.ts::createHermesShutdownRuntime --> <!-- @impl: src/container/index.ts::saveAndMergeHermes --> <!-- @test: src/__tests__/routes/session-shutdown.test.ts (REQ-SESSION-043: Delete completes after saving a relaunched legacy store with no baseline (%s)) --> <!-- @test: host/__tests__/final-sync-endpoint.test.js (save-only acknowledgement requires legacy provenance) -->
- Outside Enterprise, a nonempty whole-entry delta follows the [absent-only model fallback](memory.md#req-mem-044-consolidate-hermes-on-graceful-shutdown). An invalid or unavailable configured default leaves consolidation pending without substitution. <!-- @impl: host/src/hermes-shutdown-inference.ts::openHermesFileAgent --> <!-- @test: host/__tests__/hermes-merge-storage.test.js (uses the known native default before the saved session model) -->
- Bypassing the Hermes path in favor of ordinary teardown requires proof this launch disabled Hermes before opening its store. <!-- @impl: entrypoint.sh::configure_pi_hermes_memory --> <!-- @impl: host/src/request-router.ts::createRequestHandler --> <!-- @impl: src/container/index.ts::saveAndMergeHermes --> <!-- @impl: src/container/index.ts::stopOwnedSession --> <!-- @test: host/__tests__/pi-hermes-startup.test.js (REQ-SESSION-043: disabling an unopened Enterprise store records only this launch) --> <!-- @test: host/__tests__/final-sync-endpoint.test.js (REQ-SESSION-043: authenticated final sync observes the launch outcome) --> <!-- @test: src/__tests__/routes/session-shutdown.test.ts (REQ-SESSION-043: %s after definitive Hermes startup disable completes ordinary teardown and releases the queue) --> <!-- @test: src/__tests__/routes/session-shutdown.test.ts (REQ-SESSION-043: an unbound Hermes startup result cannot certify a save) -->
- Final save respects the configured [workspace sync scope](storage.md#req-stor-011-sync-mode-controls-workspace-scope). <!-- @impl: entrypoint.sh::bisync_with_r2 --> <!-- @test: host/__tests__/entrypoint-rclone-filters.test.js (REQ-STOR-002/004/011/031/032: production persistence policy matrix) -->
- Retry refuses [retention](memory.md#req-mem-042-retain-ten-recent-session-memory-stores) eviction known at launch. <!-- @impl: src/routes/session/lifecycle.ts::app.post --> <!-- @impl: src/container/index.ts::retrySavedHermes --> <!-- @test: src/__tests__/routes/session-shutdown.test.ts (REQ-SESSION-043: an evicted snapshot cannot start Retry (already queued %s)) --> <!-- @test: src/__tests__/routes/session-shutdown.test.ts (REQ-SESSION-043: Retry refused at launch leaves the stopped row intact) -->
- Headless Retry attempts mounted Cloudflare CA installation in system trust before Host startup for rclone. <!-- @impl: entrypoint.sh::install_enterprise_system_ca --> <!-- @test: host/__tests__/entrypoint-enterprise-ca-copilot.test.js (REQ-SESSION-043: headless Retry installs the mounted CA before starting the Host) -->
- Without an authorized model, a verified no-op can settle only while the write signal is live and wall time is before the [merge deadline](#req-session-043-queued-graceful-shutdown-and-memory-recovery); a nonempty change cannot grant a merge receipt. <!-- @test: host/__tests__/hermes-shutdown-merge.test.js (REQ-MEM-044: no authorized model permits a verified no-op but not publication of additions) --> <!-- @impl: src/container/index.ts::runHermesMerge --> <!-- @test: src/__tests__/routes/session-shutdown.test.ts (REQ-SESSION-043: Delete uses the Host %s outcome when no model is allowed) --> <!-- @test: src/__tests__/routes/session-shutdown.test.ts (REQ-SESSION-043: readback grace requires a verified receipt (%s, cutoff: %s)) -->
- Kill after a verified no-op leaves no Retry. <!-- @impl: src/container/index.ts::revokeHermesShutdown --> <!-- @test: src/__tests__/routes/session-shutdown.test.ts (REQ-SESSION-043: Kill after a verified no-op does not offer a merge retry) -->
- An eligible idle timeout requests the same queued Stop as the user; quota behavior and idle thresholds are unchanged. <!-- @impl: src/container/container-metrics.ts::collectMetrics --> <!-- @impl: src/container/session-shutdown-queue.ts::acceptShutdown --> <!-- @test: src/__tests__/routes/session-shutdown.test.ts (REQ-SESSION-043: %s Stop shares one save, consolidation and exit with the other trigger) --> <!-- @test: src/__tests__/routes/session-shutdown.test.ts (REQ-SESSION-043: the shutdown queue alarm advances idle Stop after acceptance acknowledgement is lost) --> <!-- @test: src/__tests__/routes/session-shutdown.test.ts (REQ-SESSION-043: idle Stop retries a refused final save within the original shutdown) --> <!-- @test: src/__tests__/container-metrics.test.ts (REQ-SESSION-043: an idle tick observes metrics without interrupting an accepted consolidation) --> <!-- @test: src/__tests__/container-metrics.test.ts (REQ-SESSION-043: an accepted shutdown during idle final sync prevents the subsequent idle stop) -->

**Priority:** P1

**Dependencies:** [REQ-SESSION-006](#req-session-006-user-can-start-stop-restart-and-delete-sessions), [REQ-SESSION-011](#req-session-011-graceful-shutdown-with-final-sync), [REQ-SESSION-039](#req-session-039-authorized-do-owned-native-kill)

**Verification:** Automated: [session startup admission](../../src/__tests__/container/session-stop.test.ts), [Hermes startup outcome](../../host/__tests__/pi-hermes-startup.test.js), [final-sync HTTP boundary](../../host/__tests__/final-sync-endpoint.test.js), [sync daemon signal](../../host/__tests__/entrypoint-bisync-behavior.test.js), [rclone sync-scope fixture](../../host/__tests__/entrypoint-rclone-filters.test.js), [session shutdown routes](../../src/__tests__/routes/session-shutdown.test.ts), [runtime file-agent default selection](../../host/__tests__/hermes-merge-storage.test.js), [Dashboard recovery](../../web-ui/src/__tests__/components/Dashboard.shutdown.test.tsx); Manual: [Shutdown card layout acceptance](../../documentation/lanes/container.md#shutdown-card-layout-acceptance), [Hermes shutdown storage acceptance](../../documentation/lanes/vault.md#hermes-shutdown-storage-acceptance)

**Status:** Implemented

---

### REQ-SESSION-046: Memory recovery after an unexpected exit

**Intent:** Give users a recovery choice when an enrolled session exits before consolidation completes.

**Applies To:** User

**Acceptance Criteria:**

1. A confirmed exit of the enrolled generation before consolidation finishes and before graceful teardown is claimed retains a stopped card as **Memory consolidation failed**. Temporary loss of contact does not open recovery. <!-- @impl: src/container/container-lifecycle.ts::confirmMonitoredExit --> <!-- @test: src/__tests__/routes/session-shutdown.test.ts (REQ-SESSION-043: a confirmed unexpected exit before Stop retains memory recovery (%s)) --> <!-- @test: src/__tests__/routes/session-shutdown.test.ts (REQ-SESSION-043: transient monitor loss does not start consolidation recovery) --> <!-- @test: src/__tests__/routes/session-shutdown.test.ts (REQ-SESSION-043: confirmed crash while %s retains recovery without a receipt and releases the queue) -->
2. Exit releases interrupted shutdown work without claiming save, merge, or Delete. <!-- @impl: src/lib/session-repository.ts::confirmStopped --> <!-- @test: src/__tests__/routes/session-shutdown.test.ts (REQ-SESSION-043: confirmed crash while %s retains recovery without a receipt and releases the queue) -->
3. Use the same [saved-snapshot Retry rules](#req-session-043-queued-graceful-shutdown-and-memory-recovery) after unexpected exit. <!-- @impl: src/container/index.ts::retrySavedHermes --> <!-- @test: host/__tests__/hermes-merge-storage.test.js (REQ-MEM-044: crash Retry validates its saved R2 snapshot before allowing consolidation) --> <!-- @test: src/__tests__/routes/session-shutdown.test.ts (REQ-SESSION-043: Retry launches only the headless runtime with the same confirmed snapshot (%s)) --> <!-- @test: src/__tests__/routes/session-shutdown.test.ts (REQ-SESSION-043: a confirmed unexpected exit before Stop retains memory recovery (%s)) -->
4. If Retry cannot verify a usable saved copy, it leaves the session in recovery without a merge receipt. A failed lookup alone does not establish retention loss. <!-- @test: src/__tests__/routes/session-shutdown.test.ts (REQ-SESSION-043: unpinned Retry after confirmed save retains recovery (%s)) --> <!-- @impl: src/container/index.ts::retrySavedHermes --> <!-- @test: src/__tests__/routes/session-shutdown.test.ts (REQ-SESSION-043: a confirmed unexpected exit before Stop retains memory recovery (%s)) -->

**Constraints:** Unsaved memory is not recoverable through Retry. Normal Stop, Delete, and R2 retention are unchanged.

**Priority:** P1

**Dependencies:** [REQ-SESSION-043](#req-session-043-queued-graceful-shutdown-and-memory-recovery), [REQ-MEM-044](memory.md#req-mem-044-consolidate-hermes-on-graceful-shutdown)

**Verification:** Automated: [session recovery](../../src/__tests__/routes/session-shutdown.test.ts), [saved snapshot lookup](../../host/__tests__/hermes-merge-storage.test.js)

**Status:** Implemented

---

### REQ-SESSION-045: Shutdown card presentation

**Intent:** Show shutdown progress and recovery on the existing session cards without making the workspace actionable early.

**Applies To:** User

**Acceptance Criteria:**

1. Queued or active shutdown cards disable selection. <!-- @impl: web-ui/src/components/SessionStatCard.tsx::SessionStatCard --> <!-- @test: web-ui/src/__tests__/components/Dashboard.shutdown.test.tsx (REQ-SESSION-043: accepted %s advances both card surfaces without reload or manual refresh) -->
2. Reloading either card surface restores its current shutdown phase. <!-- @impl: web-ui/src/stores/session.ts::loadSessions --> <!-- @manual: documentation/lanes/container.md#shutdown-card-layout-acceptance -->
3. Phase labels: “Memory consolidation pending” while queued or saving; “Consolidating memory” during merge. <!-- @impl: web-ui/src/components/SessionStatCard.tsx::SessionStatCard --> <!-- @test: web-ui/src/__tests__/components/Dashboard.shutdown.test.tsx (REQ-SESSION-043: accepted %s advances both card surfaces without reload or manual refresh) --> <!-- @manual: documentation/lanes/container.md#shutdown-card-layout-acceptance -->
4. Final teardown shows “Shutting down” in the same message style, until the card returns to the ordinary stopped layout or is removed after Delete. Do not show a separate metrics notice. <!-- @impl: web-ui/src/components/SessionStatCard.tsx::SessionStatCard --> <!-- @test: web-ui/src/__tests__/components/Dashboard.shutdown.test.tsx (REQ-SESSION-043: accepted %s advances both card surfaces without reload or manual refresh) -->
5. Replace both metric rows with a large centered uppercase monospace message directly on the card, without a separate backing. <!-- @impl: web-ui/src/components/SessionStatCard.tsx::SessionStatCard --> <!-- @impl: web-ui/src/styles/session-stat-card.css::.session-stat-card__shutdown-notice --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (checkSessionCard) --> <!-- @manual: documentation/lanes/container.md#shutdown-card-layout-acceptance -->
6. Regardless of failure reason, a stopped failed session shows **Memory consolidation failed** instead of metrics and offers **Retry** separately from card **Resume**. <!-- @impl: web-ui/src/components/SessionStatCard.tsx::SessionStatCard --> <!-- @test: web-ui/src/__tests__/components/Dashboard.shutdown.test.tsx (REQ-SESSION-045: both cards keep the same recovery for %s) --> <!-- @manual: documentation/lanes/container.md#shutdown-card-layout-acceptance -->
7. A stopped failed recovery card offers Delete in its actions menu, with confirmation that memory will not be consolidated. <!-- @impl: web-ui/src/components/SessionContextMenu.tsx::SessionContextMenu --> <!-- @test: web-ui/src/__tests__/components/Dashboard.shutdown.test.tsx (REQ-SESSION-043: %s recovery menu offers confirmed Delete without consolidation) -->

**Constraints:**

- The full-width 44 px accent **Retry** footer matches the regular uppercase session title without an icon. <!-- @impl: web-ui/src/styles/session-stat-card.css::.session-stat-card__retry = min-block-size: 44px --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (checkSessionCard) --> <!-- @manual: documentation/lanes/container.md#shutdown-card-layout-acceptance -->
- Neither recovery card displays internal diagnostic codes. <!-- @impl: web-ui/src/components/SessionStatCard.tsx::SessionStatCard --> <!-- @test: web-ui/src/__tests__/components/Dashboard.shutdown.test.tsx (REQ-SESSION-045: recovery cards do not show internal consolidation diagnostics) --> <!-- @manual: documentation/lanes/container.md#shutdown-card-layout-acceptance -->
- On both surfaces, keep the header position and card height stable at default text size, including during recovery. <!-- @impl: web-ui/src/styles/session-stat-card.css::.session-stat-card__shutdown-notice --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (checkSessionCard) --> <!-- @manual: documentation/lanes/container.md#shutdown-card-layout-acceptance -->
- Only active shutdown text breathes, and only when reduced motion is not preferred. <!-- @impl: web-ui/src/styles/session-stat-card.css::dashboard-icon-glow --> <!-- @manual: documentation/lanes/container.md#shutdown-card-layout-acceptance -->
- Shutdown overrides connection status: show amber (red for failed memory consolidation) and announce the phase only once. <!-- @impl: web-ui/src/lib/session-presentation.ts::sessionCardIndicator --> <!-- @test: web-ui/src/__tests__/components/SessionStatCard.test.tsx (REQ-TERM-045 AC4: %s overrides local presence with one accessible shutdown status) -->
- Preserve [REQ-SESSION-243](#req-session-243-ordered-lifecycle-presentation-and-read-availability) for metrics and the bounds in [REQ-SESSION-043](#req-session-043-queued-graceful-shutdown-and-memory-recovery).
- At 200% text size, subtitles on both surfaces remain readable without clipping or covering controls. <!-- @impl: web-ui/src/styles/session-stat-card.css::.session-stat-card__shutdown-notice --> <!-- @manual: documentation/lanes/container.md#shutdown-card-layout-acceptance -->

**Priority:** P1

**Dependencies:** [REQ-SESSION-043](#req-session-043-queued-graceful-shutdown-and-memory-recovery)

**Verification:** Automated: [Shutdown card behavior](../../web-ui/src/__tests__/components/Dashboard.shutdown.test.tsx), [status announcement](../../web-ui/src/__tests__/components/SessionStatCard.test.tsx); Manual: [Shutdown card layout acceptance](../../documentation/lanes/container.md#shutdown-card-layout-acceptance)

**Status:** Implemented

---

### REQ-SESSION-038: User can force-kill a session container

**Intent:** Dashboard and in-session menus offer an explicit KILL recovery action that reaches SDK force-destroy without waiting for graceful Stop, while retaining the session and persistent files.

**Applies To:** User

**Acceptance Criteria:**

1. Dashboard and in-session context menus offer `Kill` for `starting`, `running`, `unreachable` and persisted `stopping`, but not for a settled stopped session. A queued headless [Hermes retry](#req-session-043-queued-graceful-shutdown-and-memory-recovery) can be canceled before its runtime starts. <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-SESSION-038: dashboard KILL remains accessible for %s without entering the session) --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-SESSION-038: dashboard does not offer KILL for a confirmed-stopped session) --> <!-- @impl: web-ui/src/components/SessionDropdown.tsx::SessionDropdown --> <!-- @impl: web-ui/src/components/SessionContextMenu.tsx::SessionContextMenu --> <!-- @test: web-ui/src/__tests__/components/SessionDropdown.test.tsx (REQ-SESSION-038: KILL in the existing session menu) --> <!-- @test: web-ui/src/__tests__/components/SessionContextMenu.test.tsx (REQ-SESSION-038: optional KILL action) -->
2. KILL remains usable while a local Stop attempt is pending. <!-- @impl: web-ui/src/stores/session.ts::killSession --> <!-- @impl: web-ui/src/components/SessionDropdown.tsx::SessionDropdown --> <!-- @test: web-ui/src/__tests__/stores/session-kill.test.ts (REQ-SESSION-038: session KILL through the public store and HTTP boundary) --> <!-- @test: web-ui/src/__tests__/components/SessionDropdown.test.tsx (REQ-SESSION-038: KILL in the existing session menu) -->
3. Clicking KILL targets only the selected session. <!-- @impl: web-ui/src/components/SessionDropdown.tsx::SessionDropdown --> <!-- @impl: web-ui/src/components/SessionContextMenu.tsx::SessionContextMenu --> <!-- @impl: web-ui/src/api/client.ts::killSession --> <!-- @test: web-ui/src/__tests__/components/SessionDropdown.test.tsx (REQ-SESSION-038: KILL in the existing session menu) --> <!-- @test: web-ui/src/__tests__/components/SessionContextMenu.test.tsx (REQ-SESSION-038: optional KILL action) -->
4. The frontend retains the session row, workspace identity and tabs after KILL. <!-- @impl: web-ui/src/stores/session.ts::killSession --> <!-- @test: web-ui/src/__tests__/stores/session-kill.test.ts (REQ-SESSION-038: session KILL through the public store and HTTP boundary) -->
5. Failed or uncertain KILL presents a retryable error without inventing stopped or deleted state. <!-- @impl: web-ui/src/stores/session.ts::killSession --> <!-- @impl: web-ui/src/api/client.ts::killSession --> <!-- @test: web-ui/src/__tests__/stores/session-kill.test.ts (REQ-SESSION-038: session KILL through the public store and HTTP boundary) --> <!-- @test: web-ui/src/__tests__/api/session-kill.test.ts (REQ-SESSION-039 AC1: KILL HTTP contract) -->
6. An active local KILL attempt suppresses duplicate submissions. <!-- @impl: web-ui/src/stores/session.ts::killSession --> <!-- @test: web-ui/src/__tests__/stores/session-kill.test.ts (REQ-SESSION-038: session KILL through the public store and HTTP boundary) -->
7. The selected session's mounted runtime is disposed only after newer authoritative stopped evidence. <!-- @impl: web-ui/src/stores/session.ts::loadSessions --> <!-- @test: web-ui/src/__tests__/stores/session-kill.test.ts (REQ-SESSION-038: session KILL through the public store and HTTP boundary) -->

**Constraints:**

- Preserve Rename, Stop, Kill, Delete ordering and behavior except for the [current-session Dashboard handoff](#req-session-006-user-can-start-stop-restart-and-delete-sessions) and the [recovery-card Delete restriction](#req-session-043-queued-graceful-shutdown-and-memory-recovery). Kill uses the Material Design `file-excel-box` glyph. <!-- @impl: web-ui/src/components/SessionContextMenu.tsx::SessionContextMenu --> <!-- @test: web-ui/src/__tests__/components/SessionContextMenu.test.tsx (REQ-SESSION-038: optional KILL action) --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-SESSION-038: dashboard KILL remains accessible for %s without entering the session) -->
- Existing context-menu dismissal on action invocation remains unchanged. <!-- @impl: web-ui/src/components/SessionContextMenu.tsx::SessionContextMenu --> <!-- @test: web-ui/src/__tests__/components/SessionContextMenu.test.tsx (REQ-SESSION-038: optional KILL action) --> <!-- @test: web-ui/src/__tests__/components/SessionDropdown.test.tsx (REQ-SESSION-038: KILL in the existing session menu) -->
- Existing Stop, Rename and idle-timeout behavior remains unchanged. <!-- @impl: web-ui/src/components/SessionContextMenu.tsx::SessionContextMenu --> <!-- @impl: src/container/container-lifecycle.ts::destroy --> <!-- @test: web-ui/src/__tests__/components/SessionContextMenu.test.tsx (REQ-SESSION-038: optional KILL action) --> <!-- @test: src/__tests__/container/session-kill.test.ts (REQ-SESSION-039 / REQ-SESSION-040: DO-owned native force termination) -->
- No automatic recovery scheduler, idle-policy change or new user setting.
- KILL does not promise to save unsynced container-local edits.

**Priority:** P0

**Dependencies:** [REQ-SESSION-006](#req-session-006-user-can-stop-restart-and-delete-sessions), [REQ-SESSION-039](#req-session-039-authorized-do-owned-native-kill), [REQ-SESSION-040](#req-session-040-kill-confirmation-retry-and-generation-fencing)

**Verification:** Automated: [SessionDropdown.test.tsx](../../web-ui/src/__tests__/components/SessionDropdown.test.tsx), [SessionContextMenu.test.tsx](../../web-ui/src/__tests__/components/SessionContextMenu.test.tsx), [session-kill.test.ts](../../web-ui/src/__tests__/stores/session-kill.test.ts), [Dashboard.test.tsx](../../web-ui/src/__tests__/components/Dashboard.test.tsx)

**Status:** Implemented

---

### REQ-SESSION-039: Authorized DO-owned native KILL

**Intent:** An explicit owner-authorized KILL reaches native force-destroy independently of graceful Stop and the calling request.

**Applies To:** User

**Acceptance Criteria:**

1. KILL is an owner-authenticated addressed mutation using existing session validation, access policy and mutation protections. <!-- @impl: src/routes/session/index.ts::app --> <!-- @impl: src/routes/session/lifecycle.ts::app --> <!-- @test: src/__tests__/routes/session-kill.test.ts (REQ-SESSION-039 / REQ-SESSION-040: owner-authenticated POST /api/sessions/:id/kill) -->
2. The Worker reads current owner-scoped D1 authority and fails closed if unavailable. <!-- @impl: src/routes/session/lifecycle.ts::app --> <!-- @test: src/__tests__/routes/session-kill.test.ts (REQ-SESSION-039 / REQ-SESSION-040: owner-authenticated POST /api/sessions/:id/kill) -->
3. The DO alone claims stopping upon acceptance and owns completion independently of the HTTP caller, from termination claim through Protected Action cancellation, operational cleanup, native destruction and D1 exit confirmation. <!-- @impl: src/container/index.ts::container --> <!-- @impl: src/container/container-lifecycle.ts::stopSession --> <!-- @test: src/__tests__/container/session-kill.test.ts (REQ-SESSION-039 / REQ-SESSION-040: DO-owned native force termination) -->
4. The generation's Protected Action cancellation fence must settle successfully before operational cleanup or native termination. <!-- @impl: src/container/container-lifecycle.ts::stopSession --> <!-- @impl: src/routes/session/boundary-stop.ts::fencePendingBoundaryStart --> <!-- @test: src/__tests__/container/session-kill.test.ts (REQ-SESSION-039 / REQ-SESSION-040: DO-owned native force termination) -->
5. Operational teardown cleanup precedes awaited native force-destroy. <!-- @impl: src/container/container-lifecycle.ts::killSession --> <!-- @test: src/__tests__/container/session-kill.test.ts (REQ-SESSION-039 / REQ-SESSION-040: DO-owned native force termination) -->
6. KILL bypasses final notification drain, workspace final-sync wait and SIGTERM polling; a hung graceful Stop cannot block it. <!-- @impl: src/container/container-lifecycle.ts::killSession --> <!-- @impl: src/container/index.ts::container --> <!-- @test: src/__tests__/container/session-kill.test.ts (REQ-SESSION-039 / REQ-SESSION-040: DO-owned native force termination) -->
7. KILL preserves the D1 session row, workspace identity and persistent R2 files. <!-- @impl: src/container/container-lifecycle.ts::killSession --> <!-- @impl: src/lib/session-repository.ts::confirmStopped --> <!-- @test: src/__tests__/container/session-kill.test.ts (REQ-SESSION-039 / REQ-SESSION-040: DO-owned native force termination) -->

**Constraints:**

- Native force-destroy uses the public Containers SDK inside the owning DO.
- No SDK patch, forged identity or historical Activity replay.
- No session-row deletion or persistent-storage deletion.
- No promise to save unsynced container-local edits.

**Priority:** P0

**Dependencies:** [REQ-SESSION-006](#req-session-006-user-can-stop-restart-and-delete-sessions), [REQ-SESSION-009](#req-session-009-container-destroy-wipes-session-state), [REQ-SESSION-040](#req-session-040-kill-confirmation-retry-and-generation-fencing)

**Verification:** Automated: [session-kill.test.ts](../../src/__tests__/routes/session-kill.test.ts), [session-kill.test.ts](../../src/__tests__/container/session-kill.test.ts)

**Status:** Implemented

---

### REQ-SESSION-040: KILL confirmation, retry and generation fencing

**Intent:** KILL retains authoritative termination ownership through uncertainty and cannot affect a replacement runtime.

**Applies To:** System (session lifecycle)

**Acceptance Criteria:**

1. D1 confirms stopped only from a generation-fenced positive process-exit monitor observation or awaited native destruction confirming exit. Stale stopping, SDK hints, unevidenced callbacks, transport rejection and elapsed time cannot establish exit. <!-- @impl: src/container/container-lifecycle.ts::killSession --> <!-- @impl: src/container/container-lifecycle.ts::confirmMonitoredExit --> <!-- @impl: src/lib/session-repository.ts::confirmStoppedOrObserved --> <!-- @test: src/__tests__/container/session-kill.test.ts (REQ-SESSION-039 / REQ-SESSION-040: DO-owned native force termination) -->
2. Failed or unconfirmed destruction or D1 confirmation retains retryable termination ownership without reporting stopped or deleted. <!-- @impl: src/container/container-lifecycle.ts::stopSession --> <!-- @impl: src/container/container-lifecycle.ts::killSession --> <!-- @test: src/__tests__/container/session-kill.test.ts (REQ-SESSION-039 / REQ-SESSION-040: DO-owned native force termination) -->
3. Same-generation retries reuse the retained termination intent, including after operational identity erasure or coordinator reconstruction. <!-- @impl: src/container/container-lifecycle.ts::stopSession --> <!-- @impl: src/container/container-lifecycle.ts::killSession --> <!-- @test: src/__tests__/container/session-kill.test.ts (REQ-SESSION-039 / REQ-SESSION-040: DO-owned native force termination) -->
4. Duplicate KILL requests do not perform competing native teardowns. <!-- @impl: src/container/index.ts::container --> <!-- @test: src/__tests__/container/session-kill.test.ts (REQ-SESSION-039 / REQ-SESSION-040: DO-owned native force termination) -->
5. A retry after confirmed stopped succeeds idempotently without another teardown. <!-- @impl: src/container/container-lifecycle.ts::stopSession --> <!-- @test: src/__tests__/container/session-kill.test.ts (REQ-SESSION-039 / REQ-SESSION-040: DO-owned native force termination) -->
6. Before effects and after asynchronous work, the addressed DO validates captured owner/session identity, address, lifecycle generation and termination-intent ownership; mismatches fail closed. <!-- @impl: src/container/index.ts::container --> <!-- @impl: src/container/container-lifecycle.ts::killSession --> <!-- @impl: src/container/container-lifecycle.ts::stopSession --> <!-- @test: src/__tests__/container/session-kill.test.ts (REQ-SESSION-039 / REQ-SESSION-040: DO-owned native force termination) -->
7. Graceful teardown superseded by KILL cannot later clear a replacement generation's operational state, signal it or destroy it. <!-- @impl: src/container/container-lifecycle.ts::destroy --> <!-- @impl: src/container/container-lifecycle.ts::onStart --> <!-- @impl: src/container/container-lifecycle.ts::killSession --> <!-- @test: src/__tests__/container/session-kill.test.ts (REQ-SESSION-039 / REQ-SESSION-040: DO-owned native force termination) -->

**Constraints:**

- Current D1 authority, not erased operational keys, governs same-intent retry.
- Caller-independent completion is not automatic crash recovery or a new scheduler.

**Priority:** P0

**Dependencies:** [REQ-SESSION-018](#req-session-018-d1-lifecycle-evidence-is-generation-fenced), [REQ-SESSION-035](#req-session-035-stale-stopping-retains-ownership-until-confirmed-exit)

**Verification:** Automated: [session-kill.test.ts](../../src/__tests__/container/session-kill.test.ts), [session-kill.test.ts](../../src/__tests__/routes/session-kill.test.ts)

**Status:** Implemented

---

### REQ-SESSION-027: User can rename sessions

**Intent:** A user can change a session's display name without affecting its runtime or workspace.

**Applies To:** User

**Acceptance Criteria:**

1. Rename is available for running and stopped sessions regardless of how the existing name was assigned. <!-- @impl: web-ui/src/components/SessionContextMenu.tsx::SessionContextMenu --> <!-- @test: web-ui/src/__tests__/components/SessionContextMenu.test.tsx (REQ-SESSION-027 AC1: Rename action) --> <!-- @test: web-ui/src/__tests__/components/SessionDropdown.test.tsx (REQ-SESSION-027 AC1: rename) -->
2. After rename succeeds, the user sees the server-accepted name. <!-- @impl: web-ui/src/stores/session.ts::renameSession --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (REQ-SESSION-027 AC2: shows the name the server accepted, not the one typed) -->
3. A rejected rename leaves the session unchanged and presents the failure. <!-- @impl: web-ui/src/stores/session.ts::renameSession --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (REQ-SESSION-027 AC3: should set error on API failure) -->

**Constraints:**

- Renaming never restarts a session or alters its workspace, repositories, or terminals.

**Priority:** P1

**Dependencies:** [REQ-SESSION-001](#req-session-001-session-creation-with-name-and-agent-type)

**Verification:** Automated: [SessionContextMenu.test.tsx](../../web-ui/src/__tests__/components/SessionContextMenu.test.tsx), [SessionDropdown.test.tsx](../../web-ui/src/__tests__/components/SessionDropdown.test.tsx), [session.test.ts](../../web-ui/src/__tests__/stores/session.test.ts)

**Status:** Implemented

---

<a id="req-session-007-running-session-count-limited-per-tier"></a>
### REQ-SESSION-007: Workload-owning session count is limited per tier

**Intent:** Each Start performs best-effort capacity enforcement from the consistent D1 lifecycle projection without introducing an atomic reservation protocol.

**Applies To:** User

**Acceptance Criteria:**

1. Outside the existing stress-test bypass, before Start capacity counts only the authenticated owner's other sessions in `starting`, `running`, `unreachable`, or `stopping`, excluding the session being started. The query budget is normative at the [architecture admission boundary](../../documentation/lanes/architecture.md#capacity-caching-and-performance-assumptions). <!-- @impl: src/routes/container/lifecycle-validation.ts::validateSessionAndCheckLimits --> <!-- @impl: src/routes/container/lifecycle-validation.ts::countsTowardSessionLimit --> <!-- @impl: src/lib/session-repository.ts::listSessions --> <!-- @test: src/__tests__/lib/session-authority-outcomes.test.ts (AC1/2: %s denies another Start at cap without counting another owner) -->
2. Outside the stress-test bypass, a count at or above the configured tier cap rejects Start; an explicit zero cap blocks it. <!-- @impl: src/routes/container/lifecycle-validation.ts::validateSessionAndCheckLimits --> <!-- @test: src/__tests__/lib/session-authority-outcomes.test.ts (AC1/2: %s denies another Start at cap without counting another owner) --> <!-- @test: src/__tests__/lib/session-authority-outcomes.test.ts (AC2/4: zero blocks empty capacity while stopped creation consumes no slot) -->
3. Existing SaaS tier limits, non-SaaS role defaults, deployment overrides and stress-test bypass remain unchanged. <!-- @impl: src/routes/container/lifecycle-validation.ts::validateSessionAndCheckLimits --> <!-- @test: src/__tests__/lib/session-authority-outcomes.test.ts (AC3: existing non-SaaS stress bypass preserves the zero-cap exception) --> <!-- @test: src/__tests__/lib/session-authority-outcomes.test.ts (AC3: SaaS tier capacity wins over role cap and preserves explicit zero) --> <!-- @test: src/__tests__/lib/session-authority-outcomes.test.ts (AC3: role defaults and deployment overrides do not lose explicit zero) -->
4. Create in `stopped` does not consume capacity. <!-- @impl: src/lib/session-repository.ts::create --> <!-- @impl: src/routes/container/lifecycle-validation.ts::countsTowardSessionLimit --> <!-- @test: src/__tests__/lib/session-authority-outcomes.test.ts (AC2/4: zero blocks empty capacity while stopped creation consumes no slot) -->
5. D1 query failure fails Start closed rather than using KV, SDK state or stale client data. <!-- @impl: src/routes/container/lifecycle-validation.ts::validateSessionAndCheckLimits --> <!-- @test: src/__tests__/lib/session-authority-outcomes.test.ts (AC5: unavailable D1 rejects admission without changing durable authority) -->
6. Enforcement remains best effort: concurrent Starts may both pass and exceed the nominal cap. <!-- @impl: src/routes/container/lifecycle-validation.ts::validateSessionAndCheckLimits --> <!-- @impl: src/lib/session-repository.ts::start --> <!-- @test: src/__tests__/lib/session-authority-outcomes.test.ts (AC6: concurrent validations and later Start claims retain the specified best-effort semantics) -->

**Constraints:**

- Do not add stronger reservation guarantees.
- Session KV LIST/get operations are prohibited.

**Priority:** P1

**Dependencies:** [REQ-SESSION-001](#req-session-001-session-creation-with-complete-d1-record)

**Verification:** Automated: [session-authority-outcomes.test.ts](../../src/__tests__/lib/session-authority-outcomes.test.ts)

**Status:** Implemented

---

### REQ-SESSION-008: Container restart preserves R2 bucket

**Intent:** Restarting a session reconnects to the same R2 bucket, preserving all user files without data loss.

**Applies To:** User

**Acceptance Criteria:**

1. Restarting a session on the same workspace preserves the bucket association. <!-- @impl: src/routes/container/lifecycle.ts::startOrRestartContainer --> <!-- @test: src/__tests__/routes/container-lifecycle.test.ts (REQ-SESSION-006 AC4: restart applies changed sync preference to the same retained workspace) -->
2. Following restart, automatic idle detection remains active. <!-- @test: src/__tests__/container-metrics.test.ts (REQ-SESSION-008 AC2: reconstructed idle detection expires from its %s valid baseline) --> <!-- @impl: src/container/container-lifecycle.ts::onStart --> <!-- @test: src/__tests__/container-metrics.test.ts (should call schedule(60, "collectMetrics") on start) -->
3. Updated credentials and preferences take effect on restart without requiring container recreation. <!-- @impl: src/container/index.ts::onStart --> <!-- @test: src/__tests__/routes/container-restart-prefs.test.ts (applyPrefsOnRestart updates workspaceSyncEnabled when changed) --> <!-- @test: src/__tests__/routes/container-restart-prefs.test.ts (applyPrefsOnRestart updates fastStartEnabled when changed) --> <!-- @impl: src/container/container-env.ts::applyPrefsOnRestart --> <!-- @test: src/__tests__/routes/container-lifecycle.test.ts (REQ-SESSION-006 AC4: restart applies changed sync preference to the same retained workspace) -->
4. Restart automatically restores the workspace from persistent storage during initial sync. <!-- @impl: entrypoint.sh::initial_sync_from_r2 --> <!-- @test: host/__tests__/entrypoint-governed-sync.test.js (materializes exact remote bytes for added, removed, same-size changed, and different-size changed files) -->
5. Apply changes to idle timeout, fast-start, session mode and the owner’s [Strict Graph & Validation](agents.md#req-agent-353-active-validator-task-management) choice at the next session start without recreating the container. The strict choice applies to Code and Vibe, never mid-session or to restricted Operators. <!-- @impl: src/routes/container/lifecycle.ts::startOrRestartContainer --> <!-- @impl: src/routes/container/lifecycle.ts::strictGraphValidation --> <!-- @impl: src/container/container-env.ts::buildEnvVars --> <!-- @impl: preseed/agents/pi/extensions/todo-validator/index.ts::session --> <!-- @test: src/__tests__/container/lifecycle.test.ts (REQ-SESSION-008 AC5: same-container restart applies idle timeout, fast-start, and session mode together) --> <!-- @test: src/__tests__/routes/container-lifecycle.test.ts (REQ-SESSION-008 AC5: Start snapshots the strict graph default %s) --> <!-- @test: src/__tests__/container/lifecycle.test.ts (REQ-SESSION-008 AC5: strict graph survives a wake and clears on the next disabled start) --> <!-- @test: src/__tests__/container/operator-env.test.ts (REQ-SESSION-008 AC5: restricted operators do not inherit the owner’s task graph policy) --> <!-- @test: host/__tests__/pi-todo-validator-policy.test.js (REQ-AGENT-353 AC5: strict graph freezes mutations but permits validation and retry in ${mode}) --> <!-- @manual: documentation/lanes/preseed.md#task-validation-acceptance -->
6. Both cards show metric placeholders on a running replacement until it reports its own readings. <!-- @impl: src/lib/session-repository.ts::start --> <!-- @impl: src/lib/session-repository.ts::beginShutdownRetry --> <!-- @impl: web-ui/src/components/SessionStatCard.tsx::SessionStatCard --> <!-- @test: src/__tests__/lib/session-d1-lifecycle.test.ts (REQ-SESSION-043: %s does not carry readings into the replacement generation) --> <!-- @test: web-ui/src/__tests__/components/Dashboard.shutdown.test.tsx (REQ-SESSION-043: both cards hide the previous runtime readings after restart via %s) --> <!-- @impl: web-ui/src/stores/session.ts::loadSessions -->

**Constraints:**

- The DO reserves configuration and the conditional Start claim together. The winning request cannot inherit another request's configuration. A conflicting bucket or unattributed process is refused before mutation or teardown. <!-- @impl: src/container/index.ts::configureSessionStart --> <!-- @test: src/__tests__/container/session-stop.test.ts (only the winning configuration can claim and launch the stopped session) --> <!-- @test: src/__tests__/container/session-stop.test.ts (rejects %s without changing the configured identity) --> <!-- @test: src/__tests__/container/session-stop.test.ts (an unfenced HTTP request cannot change a running replacement) -->

**Priority:** P0

**Dependencies:** [REQ-SESSION-003](#req-session-003-r2-bucket-mounted-and-synced-on-start), [REQ-SESSION-006](#req-session-006-user-can-stop-restart-and-delete-sessions)

**Verification:** Automated: [container-metrics.test.ts](../../src/__tests__/container-metrics.test.ts), [container-restart-prefs.test.ts](../../src/__tests__/routes/container-restart-prefs.test.ts), [preferences.test.ts](../../src/__tests__/routes/preferences.test.ts), [container-lifecycle.test.ts](../../src/__tests__/routes/container-lifecycle.test.ts), [entrypoint-governed-sync.test.js](../../host/__tests__/entrypoint-governed-sync.test.js), [lifecycle.test.ts](../../src/__tests__/container/lifecycle.test.ts), [generation-scoped readings](../../src/__tests__/lib/session-d1-lifecycle.test.ts), [restart card metrics](../../web-ui/src/__tests__/components/Dashboard.shutdown.test.tsx), [Operator environment](../../src/__tests__/container/operator-env.test.ts), [Validator policy](../../host/__tests__/pi-todo-validator-policy.test.js); Manual: [Task validation acceptance](../../documentation/lanes/preseed.md#task-validation-acceptance)

**Status:** Implemented

---

### REQ-SESSION-009: Container destroy wipes session state

**Intent:** Destroying a container clears transient Durable Object state while preserving the authoritative D1 session record and persistent R2 storage.

**Applies To:** User

**Acceptance Criteria:**

1. Successful destroy clears operational session state; subsequent fetch attempts return 503. <!-- @impl: src/container/index.ts::destroy --> <!-- @test: src/__tests__/container/index.test.ts (REQ-SESSION-009 AC1: public destroy removes the forwarding credential and subsequent fetch stays unavailable without starting) -->
2. Session mode resets to default with current-generation warm-state revocation, including persistent-deletion failure. <!-- @test: src/__tests__/container/lifecycle.test.ts (REQ-SESSION-009: rejected KILL %s revokes warm credentials and keeps the termination claim retryable) --> <!-- @test: src/__tests__/container/lifecycle.test.ts (REQ-SESSION-009: deletion rejection clears warm secrets but retains durable retry authority and reports failure) --> <!-- @test: src/__tests__/container/lifecycle.test.ts (REQ-SESSION-009: deletion rejection clears warm secrets but retains durable retry authority and reports failure) --> <!-- @test: src/__tests__/container/lifecycle.test.ts (REQ-SESSION-009: rejected KILL %s revokes warm credentials and keeps the termination claim retryable) --> <!-- @impl: src/container/container-lifecycle.ts::clearOperationalMemory -->
3. Scheduled idle-metric polling is cancelled on destroy. <!-- @impl: src/container/container-lifecycle.ts::destroy --> <!-- @test: src/__tests__/container/index.test.ts (REQ-SESSION-009 AC4: a delivered metrics callback after public destroy leaves schedules and service effects unchanged) -->
4. After destroy, any delayed polling that fires detects the missing session state and exits without re-arming. <!-- @impl: src/container/container-metrics.ts::collectMetrics --> <!-- @test: src/__tests__/container/index.test.ts (REQ-SESSION-009 AC4: a delivered metrics callback after public destroy leaves schedules and service effects unchanged) -->
5. The user's persistent storage bucket and its contents are NOT deleted by destroy; files persist across sessions. <!-- @impl: src/container/index.ts::destroy --> <!-- @manual: Session replacement storage acceptance -->
6. Destroy revokes current-generation warm secrets, configuration and cached environment even if persistent deletion fails; failure remains incomplete and retryable. <!-- @impl: src/container/container-lifecycle.ts::clearOperationalMemory --> <!-- @test: src/__tests__/container/lifecycle.test.ts (REQ-SESSION-009: deletion rejection clears warm secrets but retains durable retry authority and reports failure) --> <!-- @test: src/__tests__/container/lifecycle.test.ts (REQ-SESSION-009: rejected KILL %s revokes warm credentials and keeps the termination claim retryable) -->

**Constraints:**

- Operational deletion precedes platform teardown; persistent failure still clears current-generation memory in a generation-fenced `finally` and reports incomplete cleanup.
- Retain durable shutdown/lifecycle generation and D1 retry authority without claiming all durable keys were erased.
- A changed stored generation protects replacement memory from cleanup.
- Graceful failure continues bounded drain and platform teardown before rejecting; platform exit alone is not cleanup success.
- KILL deletion/transaction failure revokes current-generation warm state but refuses dispatch or confirmed-stop publication and retains retry authority.

**Priority:** P0

**Dependencies:** [REQ-SESSION-006](#req-session-006-user-can-stop-restart-and-delete-sessions)

**Verification:** Automated: [lifecycle.test.ts](../../src/__tests__/container/lifecycle.test.ts), [index.test.ts](../../src/__tests__/container/index.test.ts); Manual: [Session replacement storage acceptance](../../documentation/lanes/storage-and-sync.md#session-replacement-storage-acceptance)

**Status:** Implemented

---

<a id="req-session-010-session-status-observable-from-dashboard"></a>
### REQ-SESSION-010: Session lifecycle is observable from one D1 projection

**Intent:** Devices share one strongly ordered backend lifecycle while terminal ACTIVE/IDLE remains local presentation.

**Applies To:** User

**Acceptance Criteria:**

1. Frequent batch status uses one owner-indexed primary-consistent D1 query, no session KV operation, and no per-session query or container/SDK probe. <!-- @test: src/__tests__/routes/session-public-d1.test.ts (REQ-SESSION-010 AC1: multi-session batch uses one owner-bound direct D1 read and no KV or container probe) --> <!-- @impl: src/routes/session/lifecycle.ts::app --> <!-- @impl: src/lib/session-repository.ts::listSessions --> <!-- @test: src/__tests__/routes/session-public-d1.test.ts (AC1/2 subsets: owner filtering, seeded lifecycle metadata and no-store response contract) -->
2. Batch status returns lifecycle, generation, revision, editor readiness, incident ID and deadline, activity timestamps, and metrics with their observation timestamp. It does not expose incident-first-observed or readiness-observed timestamps. <!-- @test: src/__tests__/routes/session-public-d1.test.ts (AC1/2 subsets: owner filtering, seeded lifecycle metadata and no-store response contract) --> <!-- @impl: src/lib/session-repository.ts::fromRow --> <!-- @impl: src/routes/session/lifecycle.ts::app --> <!-- @test: src/__tests__/routes/session-batch-status.test.ts (returns ordered lifecycle, metrics, readiness, and incident fields) -->
3. Frequent batch status returns `Cache-Control: no-store` and `Pragma: no-cache`. <!-- @impl: src/routes/session/lifecycle.ts::app --> <!-- @test: src/__tests__/routes/session-public-d1.test.ts (AC1/2 subsets: owner filtering, seeded lifecycle metadata and no-store response contract) -->

**Constraints:**

- Dashboard polling never wakes a container.
- Authentication and revocation middleware may retain unrelated KV use.

**Priority:** P0

**Dependencies:** [REQ-SESSION-001](#req-session-001-session-creation-with-complete-d1-record), [REQ-SESSION-018](#req-session-018-d1-lifecycle-evidence-is-generation-fenced)

**Verification:** Automated: [session-public-d1.test.ts](../../src/__tests__/routes/session-public-d1.test.ts), [session-presentation.test.ts](../../web-ui/src/__tests__/lib/session-presentation.test.ts), [session.test.ts](../../web-ui/src/__tests__/stores/session.test.ts)

**Status:** Implemented

---

### REQ-SESSION-243: Ordered lifecycle presentation and read availability

**Intent:** Clients retain ordered lifecycle authority while presenting device-local activity and separate read availability.

**Applies To:** User

**Acceptance Criteria:**

1. An older generation, or an older revision within the same generation, cannot replace a newer ordered lifecycle projection. Failed reads do not change lifecycle authority. <!-- @impl: web-ui/src/lib/session-presentation.ts::applyOrderedProjection --> <!-- @impl: web-ui/src/stores/session-polling.ts::refreshSessionStatusesOnce --> <!-- @test: web-ui/src/__tests__/lib/session-presentation.test.ts (ignores delayed generation and revision responses) --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (REQ-SESSION-029 AC1/AC2: stale %s batch readiness and metrics cannot overwrite a newer projection) --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (REQ-SESSION-010/012/029: failed status reads retain workspace authority and expose unavailable until recovery) -->
2. For running Terminal workspaces use green ACTIVE for [local terminal or Pi Web presence](terminal.md#req-term-045-local-terminal-presence-presents-active-or-idle), blue IDLE otherwise. Neither label persists. <!-- @impl: web-ui/src/lib/session-presentation.ts::terminalPresentation --> <!-- @impl: web-ui/src/components/SessionStatCard.tsx::SessionStatCard --> <!-- @test: web-ui/src/__tests__/components/workspace-lifecycle.test.tsx (REQ-TERM-045 AC3: local ACTIVE/IDLE never changes persisted workspace or shared lifecycle) -->
3. `starting` and `unreachable` use yellow recovery presentation and `stopped` is gray. <!-- @impl: web-ui/src/lib/session-presentation.ts::terminalPresentation --> <!-- @test: web-ui/src/__tests__/components/SessionStatCard.test.tsx (REQ-TERM-045 AC4: renders %s as %s with %s variant) -->
4. D1 read failure retains the last ordered state and shows a separate status-unavailable warning. <!-- @impl: web-ui/src/stores/session-polling.ts::refreshSessionStatusesOnce --> <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (REQ-SESSION-010/012/029: failed status reads retain workspace authority and expose unavailable until recovery) --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-SESSION-010/029: %s announces unavailable status without replacing cards and clears on recovery) -->
5. Retain updated CPU, memory and disk readings during consolidation and show them on both cards when the message clears. <!-- @impl: src/routes/session/lifecycle.ts::app --> <!-- @impl: web-ui/src/stores/session.ts::applyMetricsUpdate --> <!-- @test: src/__tests__/routes/session-shutdown.test.ts (REQ-SESSION-043: batch status serves new metrics during consolidation and the last sample after the Stop claim) --> <!-- @test: web-ui/src/__tests__/components/Dashboard.shutdown.test.tsx (REQ-SESSION-243: both surfaces swap resume details for progress and restore them after Stop) --> <!-- @test: web-ui/src/__tests__/components/Dashboard.shutdown.test.tsx (REQ-SESSION-043: retains readings on both cards when a catalog batch follows a %s poll) -->
6. Displayed metric rows use `...` for missing readings without an extra notice. Hide both rows, including placeholders, while a shutdown or recovery message is present. <!-- @impl: web-ui/src/components/SessionStatCard.tsx::SessionStatCard --> <!-- @test: web-ui/src/__tests__/components/Dashboard.shutdown.test.tsx (REQ-SESSION-043: both cards hide placeholders during %s) -->
7. An earlier, lifecycle-ordered response can supply only last-known readings for the same generation, preserving omitted fields without replacing a later read’s sample. <!-- @impl: web-ui/src/stores/session.ts::applyMetricsUpdate --> <!-- @test: web-ui/src/__tests__/components/Dashboard.shutdown.test.tsx (REQ-SESSION-043: retains readings on both cards when a catalog batch follows a %s poll) -->

**Constraints:**

- Dashboard polling never wakes a container.
- Authentication and revocation middleware may retain unrelated KV use.

**Priority:** P0

**Dependencies:** [REQ-SESSION-001](#req-session-001-session-creation-with-complete-d1-record), [REQ-SESSION-018](#req-session-018-d1-lifecycle-evidence-is-generation-fenced), [REQ-SESSION-010](#req-session-010-session-lifecycle-is-observable-from-one-d1-projection)

**Verification:** Automated: [session-presentation.test.ts](../../web-ui/src/__tests__/lib/session-presentation.test.ts), [session.test.ts](../../web-ui/src/__tests__/stores/session.test.ts), [workspace-lifecycle.test.tsx](../../web-ui/src/__tests__/components/workspace-lifecycle.test.tsx), [SessionStatCard.test.tsx](../../web-ui/src/__tests__/components/SessionStatCard.test.tsx), [Dashboard.test.tsx](../../web-ui/src/__tests__/components/Dashboard.test.tsx), [card metrics](../../web-ui/src/__tests__/components/Dashboard.shutdown.test.tsx), [shutdown routes](../../src/__tests__/routes/session-shutdown.test.ts)

**Status:** Implemented

---

### REQ-SESSION-248: Session card summaries

**Intent:** Show resource use and what is available to resume on Dashboard and switcher cards.

**Applies To:** User

**Acceptance Criteria:**

1. Dashboard and switcher cards spread CPU, MEM and HDD across the available width, stacking labels above values on narrow cards and allowing further reflow when space is too tight. <!-- @impl: web-ui/src/styles/session-stat-card.css::.stat-card__metrics --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (checkSessionCard) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#recent-sessions-acceptance --> <!-- @manual: documentation/lanes/terminal-and-ide.md#req-term-013-manual-qualification -->
2. Show observed size, including `0 B`, below readings whenever no shutdown or recovery message is visible. Leave unknown size and count blank, never an em dash. <!-- @impl: web-ui/src/components/SessionStatCard.tsx::SessionStatCard --> <!-- @test: web-ui/src/__tests__/components/SessionStatCard.test.tsx (REQ-SESSION-243: distinguishes an empty transcript and zero repos from missing observations) --> <!-- @test: web-ui/src/__tests__/components/Dashboard.shutdown.test.tsx (REQ-SESSION-243: both surfaces swap resume details for progress and restore them after Stop) -->
3. Beside the transcript size, show only the restore count for the session’s validated primary and tracked repositories, counting each repo once and distinguishing zero from unknown. <!-- @impl: src/lib/clone-targets.ts::restoreTargets --> <!-- @impl: web-ui/src/components/SessionStatCard.tsx::SessionStatCard --> <!-- @test: src/__tests__/routes/session-public-d1.test.ts (REQ-SESSION-243: resume summaries follow the exact restore set and last accepted size through Stop) --> <!-- @test: web-ui/src/__tests__/components/SessionStatCard.test.tsx (REQ-SESSION-243: distinguishes an empty transcript and zero repos from missing observations) -->
4. Authenticated observations use only file metadata for the bound Pi or Claude transcript, including unambiguous native Herdr registrations. <!-- @impl: host/src/transcript-binding.ts::resolveTranscriptBinding --> <!-- @test: host/__tests__/transcript-binding.test.js (REQ-SESSION-248: Herdr resolves the unique official workspace registration, not a focused or newest pane) --> <!-- @impl: host/src/metrics.ts::readTranscriptSize --> <!-- @test: host/__tests__/request-router.test.js (REQ-SESSION-243: reports only bytes of the bound ${mode} ${agent} transcript) -->
5. Catalog and batch report the latest accepted byte count through Stop. Missing observations preserve it; stale generations and sequences cannot replace it. <!-- @impl: src/lib/session-repository.ts::project --> <!-- @impl: src/routes/session/crud.ts::toWorkspaceApiSession --> <!-- @impl: src/routes/session/lifecycle.ts::app --> <!-- @test: src/__tests__/routes/session-public-d1.test.ts (REQ-SESSION-243: resume summaries follow the exact restore set and last accepted size through Stop) --> <!-- @test: src/__tests__/routes/session-public-d1.test.ts (REQ-SESSION-010 AC1: multi-session batch uses one owner-bound direct D1 read and no KV or container probe) -->
6. A new Start records its start time with no transcript observation carried over from the previous generation. <!-- @impl: src/lib/session-repository.ts::start --> <!-- @test: src/__tests__/routes/session-public-d1.test.ts (REQ-SESSION-243: resume summaries follow the exact restore set and last accepted size through Stop) -->
7. For stopped and unsampled running sessions, bounded owner-scoped catalog recovery prioritizes missing sizes without permanently excluding older sessions. Reject stale results after generation or revision changes. <!-- @test: src/__tests__/routes/session-public-d1.test.ts (REQ-SESSION-248: an older missing size takes priority over twenty sampled stopped sessions) --> <!-- @test: src/__tests__/routes/session-public-d1.test.ts (REQ-SESSION-248: unavailable bindings cannot permanently exclude older requests on reload) --> <!-- @impl: src/lib/saved-transcript-sizes.ts::savedTranscriptSizes --> <!-- @impl: src/lib/session-repository.ts::projectSavedSizes --> <!-- @test: src/__tests__/routes/session-public-d1.test.ts (REQ-SESSION-248: first catalog and reload recover bound sizes, including zero, without transcript GETs or batch storage I/O) --> <!-- @test: src/__tests__/routes/session-public-d1.test.ts (REQ-SESSION-248: delayed storage cannot overwrite a restarted generation or a newer live observation) -->

**Constraints:**

- Leave 0.75rem between inline labels and values on both surfaces, including Transcript and Repos. <!-- @impl: web-ui/src/styles/session-stat-card.css::.stat-card__metric --> <!-- @impl: web-ui/src/styles/session-stat-card.css::.session-stat-card__details --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (checkSessionCard) -->
- Show CPU against 100% without clamping (e.g. `18/100%`), keeping `...` for missing readings. <!-- @impl: web-ui/src/components/SessionStatCard.tsx::SessionStatCard --> <!-- @test: web-ui/src/__tests__/components/SessionStatCard.test.tsx (shows the CPU reference without clamping or inventing a reading for %s) -->
- Never expose repository names on cards, read transcript bodies for display, wake containers or perform storage recovery during batch polling.
- On both surfaces, resource and resume text matches GitHub Latest repository names (0.875rem), and resource icons match its 16 px icons. <!-- @impl: web-ui/src/styles/session-stat-card.css::.session-stat-card__body --> <!-- @impl: web-ui/src/styles/session-stat-card.css::.stat-card__metric-label --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (checkSessionCard) -->

**Priority:** P0

**Dependencies:** [REQ-SESSION-243](#req-session-243-ordered-lifecycle-presentation-and-read-availability)

**Verification:** Automated: [Metric spread and card height](../../scripts/ci/smoke-pi-web-system-rows.mjs), [card details](../../web-ui/src/__tests__/components/SessionStatCard.test.tsx), [shutdown and recovery](../../web-ui/src/__tests__/components/Dashboard.shutdown.test.tsx), [Host observations](../../host/__tests__/request-router.test.js), [bindings](../../host/__tests__/transcript-binding.test.js), [D1 session routes](../../src/__tests__/routes/session-public-d1.test.ts); Manual: [Dashboard metric labels](../../documentation/lanes/terminal-and-ide.md#recent-sessions-acceptance), [switcher comparison](../../documentation/lanes/terminal-and-ide.md#req-term-013-manual-qualification)

**Status:** Implemented

---

### REQ-SESSION-244: Lifecycle polling and ancillary scheduling

**Intent:** Frequent lifecycle refresh and separately owned ancillary work preserve serialized polling and last-good dashboard state.

**Applies To:** User

**Acceptance Criteria:**

1. Lifecycle polling starts no scheduled reads while hidden. On visibility it refreshes or joins an in-flight read, then resumes the applicable cadence without overlapping lifecycle reads. <!-- @test: web-ui/src/__tests__/stores/session.test.ts (REQ-SESSION-010 AC6: %s uses its transition or stable polling cadence) --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (REQ-SESSION-010/029 AC6: hidden polling pauses and repeated visible refreshes remain serialized) --> <!-- @impl: web-ui/src/stores/session-polling.ts::refreshSessionStatuses --> <!-- @impl: web-ui/src/stores/session-polling.ts::scheduleNextPoll --> <!-- @impl: web-ui/src/stores/session-polling.ts::handlePollingVisibilityChange -->
2. A separate ancillary endpoint handles usage, storage, entitlement, managed-release, preseed and governed migration on initial load, slower cadence and relevant events. Its reads may overlap lifecycle reads; failures retain last-good values. <!-- @test: web-ui/src/__tests__/stores/session.test.ts (REQ-SESSION-010 AC7: failed ancillary lookup preserves last-good fields and recovery replaces them) --> <!-- @test: src/__tests__/routes/session-ancillary-status.test.ts (returns cached storage and entitlement state outside the D1 hot path) --> <!-- @impl: src/routes/session/lifecycle.ts::app --> <!-- @impl: web-ui/src/stores/session-polling.ts::refreshSessionAncillaryStatus -->
3. An older batch omission cannot remove a card retained by a newer catalog. <!-- @impl: web-ui/src/stores/session-polling.ts::invalidateSessionStatusReads --> <!-- @impl: web-ui/src/stores/session-polling.ts::refreshSessionStatusesOnce --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (REQ-SESSION-029 AC2: batch absence captured before a newer catalog cannot remove its cards) -->
4. A visible session dropdown refreshes on open and uses the transition cadence unless shutdown or pending Retry takes priority. <!-- @impl: web-ui/src/stores/session-polling.ts::setSessionDropdownPolling --> <!-- @test: web-ui/src/__tests__/components/Dashboard.shutdown.test.tsx (REQ-SESSION-043: an open observer dropdown follows remote %s without a reload) -->
5. For a completed Start whose workspace is retained, three current, successful batch reads omitting the session hide both cards. An accepted row resets the streak; failed reads and stale rows do not. Hiding neither confirms deletion nor disposes the workspace. <!-- @impl: web-ui/src/stores/session-polling.ts::refreshSessionStatusesOnce --> <!-- @impl: web-ui/src/lib/session-presentation.ts::isSessionCardVisible --> <!-- @test: web-ui/src/__tests__/components/Dashboard.shutdown.test.tsx (REQ-SESSION-043: repeated omissions hide both cards without changing terminal Ready) --> <!-- @impl: web-ui/src/lib/session-presentation.ts::SESSION_REMOVAL_MISSES = 3 -->
6. Hiding a card discards its pending Delete confirmation. Selecting Delete on a visible card requires a fresh confirmation for that session. <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @impl: web-ui/src/components/SessionDropdown.tsx::SessionDropdown --> <!-- @test: web-ui/src/__tests__/components/Dashboard.shutdown.test.tsx (REQ-SESSION-244: %s discards Delete confirmation when its card is hidden) -->
7. While visible, poll one second after each settled read during observed shutdown or pending Retry. A local Retry advances a slower pending timer before acknowledgement without postponing an earlier read. <!-- @impl: web-ui/src/stores/session-polling.ts::rescheduleShutdownPolling --> <!-- @impl: web-ui/src/stores/session-polling.ts::scheduleNextPoll --> <!-- @test: web-ui/src/__tests__/components/Dashboard.shutdown.test.tsx (REQ-SESSION-244: pending Retry observes shutdown on time (already fast %s)) -->

**Constraints:**

- Dashboard polling never wakes a container.
- Authentication and revocation middleware may retain unrelated KV use.

**Priority:** P0

**Dependencies:** [REQ-SESSION-001](#req-session-001-session-creation-with-complete-d1-record), [REQ-SESSION-018](#req-session-018-d1-lifecycle-evidence-is-generation-fenced), [REQ-SESSION-010](#req-session-010-session-lifecycle-is-observable-from-one-d1-projection)

**Verification:** Automated: [session.test.ts](../../web-ui/src/__tests__/stores/session.test.ts), [session-ancillary-status.test.ts](../../src/__tests__/routes/session-ancillary-status.test.ts), [observer dropdown](../../web-ui/src/__tests__/components/Dashboard.shutdown.test.tsx)

**Status:** Implemented

---

### REQ-SESSION-011: Graceful shutdown with final sync

**Intent:** Graceful stop/delete paths attempt and await a bounded live workspace drain before terminating the container; the SIGTERM trap remains only a best-effort backstop. Explicit KILL ([REQ-SESSION-038](#req-session-038-user-can-force-kill-a-session-container)) intentionally bypasses this graceful drain.

**Applies To:** User

**Acceptance Criteria:**

1. Ordinary teardown attempts and awaits an authenticated live bidirectional R2 drain within its shared deadline, including when Delete sees transient `running:false`. Failure or timeout is audited but does not block ordinary teardown. <!-- @impl: src/container/container-lifecycle.ts::destroy --> <!-- @impl: src/container/container-lifecycle.ts::drainFinalSyncAudited --> <!-- @impl: src/container/container-lifecycle.ts::recordFinalSyncAudit --> <!-- @impl: src/container/container-metrics.ts::drainFinalSync --> <!-- @test: src/__tests__/container/index.test.ts (REQ-SESSION-011: drains a final R2 sync (POST /internal/final-sync) BEFORE signalling stop) --> <!-- @test: src/__tests__/container/index.test.ts (REQ-SESSION-011 AC1 / REQ-SESSION-019 AC1: authenticated final-sync completion precedes SIGTERM even with a transient false running flag) --> <!-- @manual: Final persistence acceptance -->
2. For runnable sync, the final-sync endpoint starts and awaits its own run, distinguishing success, failure and timeout. <!-- @impl: host/src/request-router.ts::createRequestHandler --> <!-- @test: host/__tests__/final-sync-endpoint.test.js (REQ-SESSION-011 AC2: final-sync HTTP boundary (behavioral)) -->
3. Accept `success` or `failed` only after observing `syncing` with a wall-clock timestamp strictly newer than the trigger and a terminal timestamp strictly newer than that `syncing` record. A bare `success` never confirms the triggered run. <!-- @impl: entrypoint.sh::update_sync_status --> <!-- @impl: host/src/final-sync.ts::evaluateFinalSync --> <!-- @test: host/__tests__/final-sync-endpoint.test.js (full sequence: in-flight syncing + in-flight success are skipped, then our run is accepted) --> <!-- @test: host/__tests__/final-sync-endpoint.test.js (ignores a stale terminal status (ts <= runStartedTs) once armed) -->
4. The Durable Object waits at most 120 seconds for live sync. In ordinary teardown, failure or timeout still permits Stop. <!-- @impl: src/container/container-lifecycle.ts::destroy --> <!-- @test: src/__tests__/container/index.test.ts (destroy) -->
5. Total teardown is hard-capped from teardown entry: every awaited teardown stage consumes the same 135s deadline, so storage, sync, stop, or provider stalls cannot extend the operation. <!-- @impl: src/container/container-lifecycle.ts::destroy --> <!-- @test: src/__tests__/container/index.test.ts (REQ-SESSION-011 AC5: an awaited %s stall cannot extend the shared 135-second teardown deadline) --> <!-- @test: src/__tests__/container/index.test.ts (REQ-SESSION-011 AC5: rejects at the entry-to-exit deadline and observes a later forced-destroy rejection) -->
6. User Stop, Delete, idle timeout and quota eviction use the same authenticated live drain before stopping. <!-- @impl: src/container/container-metrics.ts::collectMetrics --> <!-- @test: src/__tests__/container-metrics.test.ts (REQ-SESSION-011 AC6 / REQ-SESSION-032 AC1: quota-stop drains final agent events, then final sync, then stop) -->
7. The SIGTERM trap is retained as a best-effort backstop final sync for paths that bypass the orchestrated drain, but is no longer the primary guarantee (see [REQ-STOR-005](storage.md#req-stor-005-graceful-shutdown-performs-final-sync) for the trap's own constraints). <!-- @impl: entrypoint.sh::shutdown_handler --> <!-- @test: host/__tests__/entrypoint-shutdown.test.js (REQ-OPS-010 AC4 / REQ-STOR-003 AC6: final, periodic, and baseline bisync preserve the 100-percent deletion policy) -->

**Constraints:**

- The authoritative sync runs while the container is alive; post-SIGTERM grace is not its completion mechanism. [Queued Hermes shutdown](#req-session-043-queued-graceful-shutdown-and-memory-recovery) attempts the bounded save before teardown instead of repeating it. Stop and Delete follow the best-effort outcomes specified there.
- The final-sync endpoint timeout exceeds the DO's 120-second drain budget.
- Successful completion requires this run's `syncing` state before its terminal state.
- Final sync handles persisted disk blockers as specified in [REQ-STOR-044](storage.md#req-stor-044-disk-space-failure-visibility).
- An in-memory-only disk block may leave final sync waiting for its timeout.
- The container image retains a trappable stop signal.

**Priority:** P0

**Dependencies:** [REQ-SESSION-003](#req-session-003-r2-bucket-mounted-and-synced-on-start), [REQ-SESSION-004](#req-session-004-idle-containers-sleep-after-configurable-timeout)

**Verification:** Automated: [final-sync-endpoint.test.js](../../host/__tests__/final-sync-endpoint.test.js), [container-metrics.test.ts](../../src/__tests__/container-metrics.test.ts), [index.test.ts](../../src/__tests__/container/index.test.ts), [entrypoint-shutdown.test.js](../../host/__tests__/entrypoint-shutdown.test.js); Manual: [Final persistence acceptance](../../documentation/lanes/storage-and-sync.md#req-stor-005-final-persistence-acceptance)

**Status:** Implemented

---

### REQ-SESSION-044: Managed Pi transcript persistence on Stop

**Intent:** Reopen the exact persisted conversation after graceful teardown without treating teardown as a save receipt.

**Applies To:** User

**Acceptance Criteria:**

1. Managed Pi final sync fences new writer admissions before attempting exact writer retirement and triggering the save, including for [queued Hermes shutdown](#req-session-043-queued-graceful-shutdown-and-memory-recovery). Without release evidence it does not certify transcript preparation, even if the upload succeeds. The queued Hermes path can still bind a validated R2 snapshot for consolidation. <!-- @impl: host/src/request-router.ts::createRequestHandler --> <!-- @test: host/__tests__/final-sync-endpoint.test.js (REQ-SESSION-011: upload success does not certify an unconfirmed transcript release) --> <!-- @test: host/__tests__/final-sync-endpoint.test.js (REQ-SESSION-043: authenticated final sync observes the launch outcome) -->
2. After confirmed preparation and successful final persistence, Resume in either surface opens the exact selected Classic Pi transcript and branch if retained. Stop completion alone does not confirm persistence. <!-- @impl: host/src/pi-web-runtime.ts::createPiWebRuntime --> <!-- @manual: documentation/lanes/terminal-and-ide.md#switch-one-writer-at-a-time -->

**Constraints:** Packaged local reopen checks do not prove R2 publication or restore.

**Priority:** P1

**Dependencies:** [REQ-SESSION-011](#req-session-011-graceful-shutdown-with-final-sync), [REQ-STOR-012](storage.md#req-stor-012-main-session-transcript-cleanup)

**Verification:** Automated: [Final sync endpoint](../../host/__tests__/final-sync-endpoint.test.js); Manual: [Switch one writer at a time](../../documentation/lanes/terminal-and-ide.md#switch-one-writer-at-a-time)

**Status:** Planned

---

### REQ-SESSION-032: Final notification drain precedes shutdown sync

**Intent:** Deliberate stop paths give pending away notifications one bounded final attempt before final workspace sync and container stop.

**Applies To:** User

**Acceptance Criteria:**

1. Idle, quota, Stop, and Delete invoke one independently bounded final agent-event drain before final sync. <!-- @impl: src/container/container-metrics.ts::drainAgentEventsBeforeStop --> <!-- @impl: src/container/container-lifecycle.ts::destroy --> <!-- @test: src/__tests__/container-metrics.test.ts (REQ-SESSION-011 AC6 / REQ-SESSION-032 AC1: quota-stop drains final agent events, then final sync, then stop) --> <!-- @test: src/__tests__/container-metrics.test.ts (REQ-SESSION-032 AC1: calls final agent-event drain, then final sync, then stop) --> <!-- @test: src/__tests__/container/lifecycle.test.ts (REQ-SESSION-032 AC1/AC4-AC5: destroy preserves credentials, drains before sync, and clears storage) -->
2. A final drain makes unresolved client decisions eligible for fallback before reading events. <!-- @impl: host/src/agent-events.ts::AgentEventQueue --> <!-- @test: host/__tests__/agent-events.test.js (final drain atomically promotes pending and awaiting-confirmation events) -->
3. Neither unclaimed transport uncertainty nor termination of a durably claimed expired incident performs final agent-event or final workspace-sync drains. <!-- @impl: src/container/container-metrics.ts::collectMetrics --> <!-- @impl: src/container/container-lifecycle.ts::terminateUnreachable --> <!-- @test: src/__tests__/lib/session-d1-lifecycle.test.ts (first failed probe is nonbillable, survives reconstruction, signals at 120s even with SDK false, destroys only after 135s grace) -->
4. Teardown preserves the lifecycle Bearer and session ID until the final event request is built, then clears stored state. <!-- @impl: src/container/container-lifecycle.ts::destroy --> <!-- @test: src/__tests__/container/lifecycle.test.ts (REQ-SESSION-032 AC1/AC4-AC5: destroy preserves credentials, drains before sync, and clears storage) -->
5. When the final drain runs within native teardown, the 120-second limit is further bounded by the time left in the shared 135-second deadline, including event delivery and earlier work. <!-- @impl: src/container/container-lifecycle.ts::destroy --> <!-- @test: src/__tests__/container/lifecycle.test.ts (REQ-SESSION-032 AC5: event delivery consumes teardown time but leaves the full final-sync window) -->
6. A failed final event drain still permits final sync and container stop. <!-- @impl: src/container/container-metrics.ts::drainAgentEventsBeforeStop --> <!-- @test: src/__tests__/container-metrics.test.ts (REQ-SESSION-032 AC6: an event-drain failure still runs final sync and stop) -->
7. A failed final sync preserves the completed event attempt. It still permits ordinary container teardown. <!-- @impl: src/container/container-metrics.ts::drainFinalSync --> <!-- @test: src/__tests__/container-metrics.test.ts (REQ-SESSION-032 AC7: final-sync failure preserves the event attempt and still stops) -->

**Constraints:**

- Final notification drain precedes R2 sync. [Queued Hermes shutdown](#req-session-043-queued-graceful-shutdown-and-memory-recovery) consumes both before teardown and does not repeat either. Ordinary teardown stays within 135 seconds after failed or timed-out drains.

**Priority:** P0

**Dependencies:** [REQ-SESSION-011](#req-session-011-graceful-shutdown-with-final-sync), [REQ-SESSION-024](#req-session-024-recovery-deadline-and-termination-intent-are-durable), [REQ-TERM-023](terminal.md#req-term-023-away-only-agent-notification-delivery), [REQ-SEC-024](security.md#req-sec-024-agent-notification-delivery-trust-boundaries)

**Verification:** Automated: [agent-events.test.js](../../host/__tests__/agent-events.test.js), [container-metrics.test.ts](../../src/__tests__/container-metrics.test.ts), [lifecycle.test.ts](../../src/__tests__/container/lifecycle.test.ts), [session-d1-lifecycle.test.ts](../../src/__tests__/lib/session-d1-lifecycle.test.ts)

**Status:** Implemented

---

<a id="req-session-028-session-metadata-projection-compatibility"></a>
### REQ-SESSION-028: Session authority has no KV compatibility path

**Intent:** After clean-slate cutover, all session catalog and lifecycle behavior uses D1 without migration or shadow state.

**Applies To:** System (session lifecycle)

**Acceptance Criteria:**

1. Session CRUD, discovery, status, metrics, admission, terminal/editor authorization, sync fanout, managed reconciliation and user cleanup perform no session KV LIST/get/write. <!-- @test: src/__tests__/routes/session-public-d1.test.ts (REQ-SESSION-028 AC1-3: CRUD leaves unrelated KV bytes intact and never accesses session KV) --> <!-- @test: src/__tests__/container-metrics.test.ts (REQ-SESSION-020 AC1-2: one complete authenticated observation projects without a D1 pre-read or readback) --> <!-- @test: src/__tests__/routes/session-public-d1.test.ts (serves D1 catalog/status/create without importing or deleting conflicting legacy records) --> <!-- @impl: src/lib/session-repository.ts::D1SessionRepository --> <!-- @impl: src/lib/session-helpers.ts::listRunningSessionIds --> <!-- @impl: src/lib/session-helpers.ts::hasOwningSessionContainer -->
2. There is no legacy-session import, backfill, dual write, shadow projection, fallback read or reverse migration. <!-- @test: src/__tests__/routes/session-public-d1.test.ts (REQ-SESSION-028 AC1-3: CRUD leaves unrelated KV bytes intact and never accesses session KV) --> <!-- @impl: src/lib/session-repository.ts::D1SessionRepository --> <!-- @test: src/__tests__/routes/session-public-d1.test.ts (fails closed during a D1 outage rather than falling back to preserved legacy sessions) -->
3. Session-specific KV helpers and list metadata types are removed or narrowed so unrelated KV data remains intact. <!-- @test: src/__tests__/routes/session-public-d1.test.ts (REQ-SESSION-028 AC1-3: CRUD leaves unrelated KV bytes intact and never accesses session KV) --> <!-- @test: src/__tests__/routes/session-public-d1.test.ts (serves D1 catalog/status/create without importing or deleting conflicting legacy records) --> <!-- @impl: src/lib/kv-keys.ts::listAllKvKeys --> <!-- @impl: src/lib/kv-keys.ts::getPreferencesKey -->
4. A stopped session remains an ordinary D1 row until Delete hard-deletes it. <!-- @test: src/__tests__/lib/session-authority-outcomes.test.ts (REQ-SESSION-018 AC4 / REQ-SESSION-028 AC4: retained stopped row restarts and Delete fences late writers) --> <!-- @impl: src/lib/session-repository.ts::confirmStopped --> <!-- @impl: src/lib/session-repository.ts::deleteConfirmed -->
5. Post-cutover rollback uses a reviewed D1-compatible build or forward fix and never a KV-only Worker. <!-- @manual: Before an authorized rollback, review candidate D1 compatibility and retained session authority using documentation/lanes/deployment.md#production-rollback and documentation/lanes/container.md#cutover-boundary; reject KV-only builds or choose a reviewed forward fix. No rollback qualification is claimed by this procedure. -->

**Constraints:** Credentials, preferences, configuration, entitlements, managed releases, storage caches and unrelated records remain in existing stores.

**Priority:** P0

**Dependencies:** [REQ-SESSION-001](#req-session-001-session-creation-with-complete-d1-record)

**Verification:** Automated: [session-public-d1.test.ts](../../src/__tests__/routes/session-public-d1.test.ts), [session-authority-outcomes.test.ts](../../src/__tests__/lib/session-authority-outcomes.test.ts), [container-metrics.test.ts](../../src/__tests__/container-metrics.test.ts); Manual: [D1-compatible rollback review](session-lifecycle.md#req-session-028-session-authority-has-no-kv-compatibility-path)

**Status:** Implemented

---

<a id="req-session-029-latest-session-load-owns-batch-derived-state"></a>
### REQ-SESSION-029: Ordered client state retains last good authority

**Intent:** Concurrent loads and D1 outages cannot replace newer lifecycle context or mounted workspaces with stale data or errors.

**Applies To:** User

**Acceptance Criteria:**

1. Session responses are applied only when their generation/revision pair is newer than or equal to the client's accepted pair under the defined monotonic ordering. <!-- @test: web-ui/src/__tests__/stores/session.test.ts (REQ-SESSION-029 AC1: equal or newer catalog revision %s still updates current metadata) --> <!-- @impl: web-ui/src/lib/session-presentation.ts::applyOrderedProjection --> <!-- @impl: web-ui/src/stores/session-polling.ts::refreshSessionStatusesOnce -->
2. Earlier requests can apply ordered lifecycle evidence without changing availability. <!-- @test: web-ui/src/__tests__/stores/session.test.ts (REQ-SESSION-029 AC2: stale catalog $generation/$revision preserves the complete newer session metadata) --> <!-- @impl: web-ui/src/stores/session.ts::loadSessions --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (REQ-SESSION-029 AC2: an older catalog cannot undo successful %s) --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (REQ-SESSION-029 AC1/AC2: stale %s batch readiness and metrics cannot overwrite a newer projection) --> <!-- @impl: web-ui/src/stores/session-polling.ts::beginSessionStatusRead --> <!-- @test: web-ui/src/__tests__/components/Dashboard.shutdown.test.tsx (REQ-SESSION-043: retains readings on both cards when a catalog batch follows a %s poll) -->
3. A stale failure cannot replace the latest request's availability state. <!-- @impl: web-ui/src/stores/session-polling.ts::beginSessionStatusRead --> <!-- @impl: web-ui/src/stores/session.ts::loadSessions --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (REQ-SESSION-029 AC3: old poll failure cannot replace newer successful catalog availability) --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (REQ-SESSION-029 AC3: old catalog failure cannot replace newer successful poll availability) -->
4. A D1 status-read failure presents a distinct accessible status-unavailable warning on the Dashboard. <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-SESSION-010/029: %s announces unavailable status without replacing cards and clears on recovery) -->
5. Read failure retains last good session records, metrics and ancillary values without removing sessions, disposing terminal/editor state, or synthesizing lifecycle transitions. <!-- @impl: web-ui/src/stores/session-polling.ts::refreshSessionStatusesOnce --> <!-- @impl: web-ui/src/stores/session.ts::loadSessions --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (REQ-SESSION-010/012/029: failed status reads retain workspace authority and expose unavailable until recovery) -->
6. Background polling remains serialized by a one-request-in-flight guard. <!-- @test: web-ui/src/__tests__/stores/session.test.ts (REQ-SESSION-010/029 AC6: hidden polling pauses and repeated visible refreshes remain serialized) --> <!-- @impl: web-ui/src/stores/session-polling.ts::refreshSessionStatuses --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (REQ-SESSION-029 AC6: overlapping visibility refreshes count one successful absence, not three) -->
7. Accepted initial session catalogs and ordered status updates are published without waiting for unrelated ancillary work. <!-- @impl: web-ui/src/stores/session.ts::loadSessions --> <!-- @impl: web-ui/src/stores/session-polling.ts::refreshSessionStatuses --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (REQ-SESSION-029 AC7: initial authoritative cards appear before pending batch and ancillary reads) --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (REQ-SESSION-029 AC7: slow ancillary work cannot hold a newer lifecycle projection) -->

**Constraints:**

- Transport unreachability and D1 status unavailability are separate notices and state machines.
- Metrics from an earlier read follow the [last-known fallback](#req-session-243-ordered-lifecycle-presentation-and-read-availability). <!-- @impl: web-ui/src/stores/session.ts::applyMetricsUpdate --> <!-- @test: web-ui/src/__tests__/components/Dashboard.shutdown.test.tsx (REQ-SESSION-043: retains readings on both cards when a catalog batch follows a %s poll) -->

**Priority:** P0

**Dependencies:** [REQ-SESSION-010](#req-session-010-session-lifecycle-is-observable-from-one-d1-projection)

**Verification:** Automated: [session-presentation.test.ts](../../web-ui/src/__tests__/lib/session-presentation.test.ts), [session.test.ts](../../web-ui/src/__tests__/stores/session.test.ts), [Dashboard.test.tsx](../../web-ui/src/__tests__/components/Dashboard.test.tsx), [catalog and poll overlap](../../web-ui/src/__tests__/components/Dashboard.shutdown.test.tsx)

**Status:** Implemented

---

<a id="req-session-030-negative-kv-evidence-preserves-lifecycle-owned-sessions"></a>
<a id="req-session-030-one-time-clean-slate-cutover-is-guarded-and-exact"></a>
### REQ-SESSION-030: Clean-slate D1 admission is live on deployment

**Intent:** A D1-only deployment admits new sessions immediately without importing, reading, or deleting legacy KV session records.

**Applies To:** User

**Acceptance Criteria:**

1. The additive D1 migrations apply safely before the reviewed D1-only Worker and matching image are admitted. <!-- @impl: .github/workflows/deploy.yml::Resolve, bind, and migrate usage database --> <!-- @impl: scripts/ci/prepare-usage-d1.mjs::prepareUsageD1 --> <!-- @test: src/__tests__/ci/usage-d1-deploy.test.ts (creates one absent database with supported Wrangler arguments, resolves its ID, then applies migrations) -->
2. Create and Start admission is open in every environment immediately after deployment. <!-- @impl: src/lib/session-repository.ts::create --> <!-- @impl: src/lib/session-repository.ts::start --> <!-- @test: src/__tests__/lib/session-cutover.test.ts (opens Create and Start admission when the deployment completion migration runs) -->
3. Legacy KV session records have no authority, compatibility read, migration, or automatic deletion path. <!-- @test: src/__tests__/routes/session-public-d1.test.ts (serves D1 catalog/status/create without importing or deleting conflicting legacy records) --> <!-- @test: src/__tests__/routes/session-public-d1.test.ts (fails closed during a D1 outage rather than falling back to preserved legacy sessions) --> <!-- @impl: src/lib/session-repository.ts::D1SessionRepository -->

**Constraints:** The D1 authority starts clean; deployment never blocks a new session on legacy-session quiescence or cleanup.

**Priority:** P0

**Dependencies:** [REQ-SESSION-028](#req-session-028-session-authority-has-no-kv-compatibility-path)

**Verification:** Automated: [session-cutover.test.ts](../../src/__tests__/lib/session-cutover.test.ts), [usage-d1-deploy.test.ts](../../src/__tests__/ci/usage-d1-deploy.test.ts), [session-public-d1.test.ts](../../src/__tests__/routes/session-public-d1.test.ts)

**Status:** Implemented

---

<a id="req-session-012-wake-loop-prevention"></a>
### REQ-SESSION-012: Transport retry never invents lifecycle state

**Intent:** Browser reconnect and container forwarding preserve recoverable transport uncertainty without waking or disposing a surviving runtime.

**Applies To:** User

**Acceptance Criteria:**

1. Public HTTP and WebSocket forwarding cannot auto-start a container. With authenticated owner-scoped D1 authorization, forwarding may reach a verified existing process after coordinator reconstruction; SDK `running` alone is not survival evidence. <!-- @test: src/__tests__/container/index.test.ts (proxies ordinary HTTP to the existing host without starting another process) --> <!-- @impl: src/container/index.ts::fetch --> <!-- @impl: src/routes/terminal.ts::handleWebSocketUpgrade --> <!-- @impl: src/lib/container-helpers.ts::forwardExisting --> <!-- @test: src/__tests__/container/index.test.ts (should return 503 for non-internal routes when container is not running) --> <!-- @test: src/__tests__/container/index.test.ts (forwards to the surviving runtime with its existing auth token despite stale persisted SDK state) --> <!-- @test: src/__tests__/routes/terminal-ws.test.ts (REQ-SESSION-012 AC1: absent runtime returns retryable 1013 without invoking auto-starting SDK fetch) -->
2. Terminal WebSocket upgrades receive authoritative 4503 only from current D1 `stopping` or `stopped` evidence; transient forwarding failures remain retryable. <!-- @impl: src/routes/terminal.ts::app --> <!-- @impl: src/container/index.ts::fetch --> <!-- @test: src/__tests__/routes/terminal-ws.test.ts (REQ-SESSION-012 AC2 / REQ-SEC-020 AC4: D1 %s remains retryable despite transient SDK stop) --> <!-- @test: src/__tests__/routes/terminal-ws.test.ts (REQ-SESSION-012 AC3 / REQ-SEC-020 AC2: D1 %s closes 4503 without probing a healthy SDK container) -->
3. During `unreachable`, the client retains terminal and editor state, tabs, and tiling. Terminal reconnect uses bounded-jitter backoff; editor retention does not depend on that retry loop. <!-- @test: web-ui/src/__tests__/stores/terminal.test.ts (REQ-SESSION-012 AC3: delivered retries respect jitter extreme $random and the delay cap) --> <!-- @test: web-ui/src/__tests__/stores/terminal-workspace.test.ts (REQ-SESSION-012 AC3: unreachable reconciliation retains workspace tabs, focus and layout through recovery) --> <!-- @test: web-ui/src/__tests__/components/TerminalArea.test.tsx (REQ-SESSION-012 AC3 / TERM-045 AC5: retains the same rendered panes through unreachable and recovery) --> <!-- @impl: web-ui/src/stores/terminal.ts::connect --> <!-- @impl: web-ui/src/lib/session-presentation.ts::isMountedLifecycle --> <!-- @impl: web-ui/src/stores/terminal-workspace.ts::terminalWorkspaceStore -->
4. Authenticated terminal upgrades reconnect to the verified existing process without starting a replacement or allocating a new generation. Absent or unverified runtime remains retryable; authoritative D1 `stopping`/`stopped` still closes 4503. <!-- @impl: src/container/index.ts::fetch --> <!-- @impl: src/routes/terminal.ts::handleWebSocketUpgrade --> <!-- @test: src/__tests__/container/index.test.ts (native terminal upgrade fails closed when the existing runtime is absent) --> <!-- @test: src/__tests__/container/index.test.ts (REQ-SESSION-012 AC4: native terminal fetch probes only the existing port when SDK state is stale) --> <!-- @test: src/__tests__/routes/terminal-ws.test.ts (REQ-SESSION-012 AC4: a surviving runtime with stale SDK stopped state forwards health and authenticated terminal without starting) -->
5. Client countdown expiry changes messaging only and cannot declare stopped or dispose the workspace. <!-- @impl: web-ui/src/lib/sleep-timer.ts::getSleepTimerInfo --> <!-- @impl: web-ui/src/components/SessionStatCard.tsx::SessionStatCard --> <!-- @impl: web-ui/src/lib/session-presentation.ts::terminalPresentation --> <!-- @test: web-ui/src/__tests__/components/workspace-lifecycle.test.tsx (expires the rendered idle timer without inventing stopped lifecycle) -->
6. D1 read failure retains transport state and shows status unavailable; it never synthesizes `unreachable` or `stopped`. <!-- @impl: web-ui/src/stores/session-polling.ts::refreshSessionStatusesOnce --> <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (REQ-SESSION-010/012/029: failed status reads retain workspace authority and expose unavailable until recovery) -->
7. Accepted terminal and IDE WebSockets relay both ways to the existing runtime and preserve sendable close codes/reasons. Socket errors close the opposite end with retryable 1011, as does abnormal terminal upstream 1006. <!-- @impl: src/container/index.ts::fetch --> <!-- @test: src/__tests__/container/terminal-ws-relay.test.ts (terminal and IDE WebSocket relay owned by the Container Durable Object) --> <!-- @test: src/__tests__/container/terminal-ws-relay.test.ts (REQ-SESSION-012 AC7: abnormal terminal upstream close delivers 1011 and a reconnect restores I/O on the same generation without starting) --> <!-- @test: web-ui/src/__tests__/stores/terminal.test.ts (REQ-SESSION-012 AC7 / REQ-TERM-003: delivered 1011 backs off, restores the same terminal and accepts fresh input/output) -->

**Constraints:**

- Disposal requires newer authoritative stopping/stopped evidence or explicit successful deletion.
- Terminal relays send container-only heartbeats every 15 seconds; IDE relays send none, and either end's close or error stops heartbeat work. <!-- @impl: src/container/index.ts::fetch --> <!-- @test: src/__tests__/container/terminal-ws-relay.test.ts (keepalive while a relay is open) -->

- Absent-status 1005 normalizes to final 1000; genuine 1000 stays final.
- IDE and client-originated 1006 retain their existing 1000 mapping.
- Terminal recovery uses the existing backoff and authoritative restore without replacing the workload generation.

**Priority:** P0

**Dependencies:** [REQ-SESSION-010](#req-session-010-session-lifecycle-is-observable-from-one-d1-projection), [REQ-SESSION-021](#req-session-021-complete-transport-failure-opens-one-unreachable-incident)

**Verification:** Automated: [terminal-ws-relay.test.ts](../../src/__tests__/container/terminal-ws-relay.test.ts), [index.test.ts](../../src/__tests__/container/index.test.ts), [terminal-ws.test.ts](../../src/__tests__/routes/terminal-ws.test.ts), [session-presentation.test.ts](../../web-ui/src/__tests__/lib/session-presentation.test.ts), [session.test.ts](../../web-ui/src/__tests__/stores/session.test.ts), [TerminalArea.test.tsx](../../web-ui/src/__tests__/components/TerminalArea.test.tsx), [workspace-lifecycle.test.tsx](../../web-ui/src/__tests__/components/workspace-lifecycle.test.tsx), [terminal.test.ts](../../web-ui/src/__tests__/stores/terminal.test.ts); Manual: [Terminal snapshot restoration acceptance](../../documentation/lanes/terminal-and-ide.md#terminal-snapshot-restoration-acceptance)

**Status:** Implemented

---

### REQ-SESSION-245: Transport recovery terminal snapshot and editor state

**Intent:** Recovery restores authoritative terminal contents while retaining editor state and deliberately discarding prior terminal selection and viewport position.

**Applies To:** User

**Acceptance Criteria:**

1. Terminal reattachment replaces client buffer/scrollback with the authoritative host snapshot; prior terminal selection and viewport position are not retained. <!-- @manual: Terminal snapshot restoration acceptance --> <!-- @impl: web-ui/src/stores/terminal.ts::connect -->
2. During `unreachable` and terminal reattachment, editor state stays intact. <!-- @impl: web-ui/src/lib/session-presentation.ts::isMountedLifecycle --> <!-- @manual: Terminal snapshot restoration acceptance — observe editor state through transport interruption and reattachment. -->

**Constraints:** Disposal requires newer authoritative stopping/stopped evidence or explicit successful deletion.

**Priority:** P0

**Dependencies:** [REQ-SESSION-010](#req-session-010-session-lifecycle-is-observable-from-one-d1-projection), [REQ-SESSION-021](#req-session-021-complete-transport-failure-opens-one-unreachable-incident), [REQ-SESSION-012](#req-session-012-transport-retry-never-invents-lifecycle-state)

**Verification:** Manual: [Terminal snapshot restoration acceptance](../../documentation/lanes/terminal-and-ide.md#terminal-snapshot-restoration-acceptance)

**Status:** Implemented

---

### REQ-SESSION-013: Sleep timer countdown UI

**Intent:** Users see an estimated idle countdown; the server retains authority over actual session stop.

**Applies To:** User

**Acceptance Criteria:**

1. A clock icon on session cards shows the countdown. <!-- @impl: web-ui/src/components/SessionStatCard.tsx::SessionStatCard --> <!-- @test: web-ui/src/__tests__/components/SessionStatCard.test.tsx (Sleep timer icon) -->
2. The card countdown is visible when less than 10 minutes remain. <!-- @impl: web-ui/src/components/SessionStatCard.tsx::SessionStatCard --> <!-- @test: web-ui/src/__tests__/components/SessionStatCard.test.tsx (shows warning timer when remaining < 10 min) -->
3. The countdown uses the warning treatment below 10 minutes remaining. <!-- @impl: web-ui/src/lib/sleep-timer.ts::getSleepTimerInfo --> <!-- @test: web-ui/src/__tests__/components/SessionStatCard.test.tsx (shows warning timer when remaining < 10 min) -->
4. The countdown uses the critical treatment below 5 minutes remaining. <!-- @impl: web-ui/src/lib/sleep-timer.ts::getSleepTimerInfo --> <!-- @test: web-ui/src/__tests__/components/SessionStatCard.test.tsx (shows critical timer when remaining < 5 min) -->
5. The card countdown is hidden for stopped sessions. <!-- @impl: web-ui/src/components/SessionStatCard.tsx::SessionStatCard --> <!-- @test: web-ui/src/__tests__/components/SessionStatCard.test.tsx (hides timer for stopped sessions) -->
6. The card estimates remaining time from the currently loaded sleep preference minus elapsed idle time. Without a preference or activity timestamp, it shows no countdown. <!-- @impl: web-ui/src/components/SessionStatCard.tsx::SessionStatCard --> <!-- @impl: web-ui/src/lib/sleep-timer.ts::getSleepTimerInfo --> <!-- @test: web-ui/src/__tests__/lib/sleep-timer.test.ts (getSleepTimerInfo / REQ-SESSION-013 (sleep timer countdown UI)) -->
7. Running projections use D1 input when it is at or after the current Start claim; they use the claim timestamp when newer input is absent. The claim is not a native process-start measurement. <!-- @impl: src/lib/session-repository.ts::fromRow --> <!-- @impl: src/routes/session/crud.ts::toWorkspaceApiSession --> <!-- @impl: src/routes/session/lifecycle.ts::app --> <!-- @test: src/__tests__/routes/session.test.ts (REQ-SESSION-013: list and detail use D1 input time for a resumed running session) --> <!-- @test: src/__tests__/routes/session.test.ts (REQ-SESSION-013: batch status uses fresh D1 terminal input for the countdown without changing lifecycle) --> <!-- @test: src/__tests__/routes/session.test.ts (REQ-SESSION-013: a restarted run without new input uses its current start rather than prior input) --> <!-- @test: src/__tests__/routes/session.test.ts (REQ-SESSION-013: batch status uses the current start when a restarted run has no new input) -->

**Notes:** Sleep timer countdown UI is validated manually per the checklist in [documentation/lanes/troubleshooting.md](../../documentation/lanes/troubleshooting.md).

**Constraints:**

- A queued session that is still running retains its idle countdown. <!-- @impl: web-ui/src/components/SessionStatCard.tsx::SessionStatCard --> <!-- @test: web-ui/src/__tests__/components/SessionStatCard.test.tsx (REQ-SESSION-013: a queued running card retains its idle countdown) -->
- Non-running sessions retain lifecycle `lastActiveAt` for context expiry.
- Countdown projection cannot change stop authority.

**Priority:** P2

**Dependencies:** [REQ-SESSION-004](#req-session-004-idle-containers-sleep-after-configurable-timeout)

**Verification:** Automated: [session.test.ts](../../src/__tests__/routes/session.test.ts), [SessionStatCard.test.tsx](../../web-ui/src/__tests__/components/SessionStatCard.test.tsx), [sleep-timer.test.ts](../../web-ui/src/__tests__/lib/sleep-timer.test.ts)

**Status:** Implemented

---

### REQ-SESSION-036: Header sleep countdown presentation

**Intent:** The active running session's header independently presents its remaining idle time.

**Applies To:** User

**Acceptance Criteria:**

1. The header clock control shows the active running session's countdown. <!-- @impl: web-ui/src/components/Header.tsx::Header --> <!-- @test: web-ui/src/__tests__/components/Header.test.tsx (REQ-SESSION-036 AC1: opens the active running session countdown and explains idle stopping) -->
2. The header countdown is visible below ten minutes remaining. <!-- @impl: web-ui/src/components/Header.tsx::Header --> <!-- @test: web-ui/src/__tests__/components/Header.test.tsx (REQ-SESSION-036 AC2: shows the Header countdown only below ten minutes and before expiry ($remainingMs ms remaining)) -->
3. The header countdown uses warning treatment below ten minutes remaining. <!-- @impl: web-ui/src/components/Header.tsx::Header --> <!-- @test: web-ui/src/__tests__/components/Header.test.tsx (REQ-SESSION-036 $ac: renders $bucket with its warning or critical treatment ($remainingMs ms remaining)) -->
4. The header countdown uses critical treatment below five minutes remaining. <!-- @impl: web-ui/src/components/Header.tsx::Header --> <!-- @test: web-ui/src/__tests__/components/Header.test.tsx (REQ-SESSION-036 $ac: renders $bucket with its warning or critical treatment ($remainingMs ms remaining)) -->
5. Stopped or absent active sessions show no header countdown. <!-- @impl: web-ui/src/components/Header.tsx::Header --> <!-- @test: web-ui/src/__tests__/components/Header.test.tsx (REQ-SESSION-036 AC5: hides the Header countdown when the active session is $state even when another session is running) -->
6. The header recomputes remaining time from configured timeout minus elapsed idle time as time passes. <!-- @impl: web-ui/src/components/Header.tsx::Header --> <!-- @impl: web-ui/src/lib/sleep-timer.ts::getSleepTimerInfo --> <!-- @test: web-ui/src/__tests__/components/Header.test.tsx (REQ-SESSION-036 AC6: recomputes the configured idle countdown as time passes without session updates) -->
7. The header uses current-run terminal input or current-run start before new input, never prior-run input. <!-- @impl: web-ui/src/components/Header.tsx::Header --> <!-- @impl: web-ui/src/lib/sleep-timer.ts::getSleepTimerInfo --> <!-- @test: web-ui/src/__tests__/components/Header.test.tsx (REQ-SESSION-036 AC7: uses current-run start before new input ($context)) -->

**Constraints:** Header presentation cannot change Stop authority; non-running lifecycle context remains governed by [REQ-SESSION-013](#req-session-013-sleep-timer-countdown-ui).

**Priority:** P2

**Dependencies:** [REQ-SESSION-013](#req-session-013-sleep-timer-countdown-ui)

**Verification:** Automated: [Header.test.tsx](../../web-ui/src/__tests__/components/Header.test.tsx)

**Status:** Implemented

---

### REQ-SESSION-014: User-configurable auto-sleep timeout in Settings

**Intent:** Users choose how long their sessions stay alive when idle.

**Applies To:** User

**Acceptance Criteria:**

1. Settings offers exactly five selectable idle presets: 1h, 2h, 4h, 8h and 12h. <!-- @impl: web-ui/src/components/settings/SessionSection.tsx::SessionSection --> <!-- @test: web-ui/src/__tests__/components/settings/SessionSection.test.tsx (offers exactly five enabled presets and submits the selected 12h value) --> <!-- @test: src/__tests__/routes/session-sleep-timeout.test.ts (REQ-SESSION-014: User-configurable auto-sleep timeout in Settings) -->
2. Free, paid, and Enterprise sessions honor the same idle preference and default to one hour when unset. <!-- @impl: src/routes/container/lifecycle-validation.ts::resolveEffectiveSleepAfter --> <!-- @test: src/__tests__/routes/container-r2-start.test.ts (REQ-SESSION-014 AC2: %s Start (Enterprise=%s, saved=%s) forwards %s) -->
3. Admins and users with active plans, including Free, can change the timeout. The Settings control remains disabled for users without an active plan unless they are admins. <!-- @impl: web-ui/src/components/SettingsPanel.tsx::canChangeSleepAfter --> <!-- @test: web-ui/src/__tests__/components/SettingsPanel.test.tsx (REQ-SESSION-004 AC7 / REQ-SESSION-014 AC3: disables auto-sleep for a non-admin without an active plan) --> <!-- @impl: web-ui/src/components/settings/SessionSection.tsx::SessionSection --> <!-- @test: web-ui/src/__tests__/components/SettingsPanel.test.tsx (REQ-SESSION-014 AC3: a Free user can change auto-sleep in Settings) --> <!-- @test: web-ui/src/__tests__/components/SettingsPanel.test.tsx (lets an administrator change auto-sleep even when the account tier is free) --> <!-- @test: web-ui/src/__tests__/components/settings/SessionSection.test.tsx (REQ-SESSION-004 AC6: idle-timeout dropdown gating) -->
4. The selected preference is saved durably and applied on the next session start. <!-- @impl: src/routes/container/lifecycle-validation.ts::resolveEffectiveSleepAfter --> <!-- @test: src/__tests__/routes/session-sleep-timeout.test.ts (REQ-SESSION-014: User-configurable auto-sleep timeout in Settings) --> <!-- @impl: src/routes/preferences.ts::app --> <!-- @impl: src/routes/container/lifecycle.ts::startOrRestartContainer -->
5. Reading saved legacy minute preferences does not rewrite their duration or replace them with the new default. <!-- @impl: src/routes/preferences.ts::app --> <!-- @test: src/__tests__/routes/session-sleep-timeout.test.ts (keeps saved legacy %s readable until explicitly changed) -->
6. Legacy minute preferences display as disabled current values, never as new selectable presets. <!-- @impl: web-ui/src/components/settings/SessionSection.tsx::SessionSection --> <!-- @test: web-ui/src/__tests__/components/settings/SessionSection.test.tsx (displays legacy %s honestly without offering it as a new selection) -->
7. Preference response validation preserves all supported idle durations, including legacy `5m`, and other accepted fields through hydration and updates. <!-- @impl: web-ui/src/lib/schemas.ts::UserPreferencesSchema --> <!-- @test: web-ui/src/__tests__/api/client.test.ts (accepts %s in GET and PATCH responses without expanding the PATCH request) --> <!-- @test: web-ui/src/__tests__/components/preferences-hydration.test.tsx (REQ-SESSION-014 / REQ-VAULT-033 / REQ-IDE-003: HTTP preference hydration) -->

**Constraints:**

None.

**Priority:** P1

**Dependencies:** [REQ-SESSION-004](#req-session-004-idle-containers-sleep-after-configurable-timeout)

**Verification:** Automated: [session-sleep-timeout.test.ts](../../src/__tests__/routes/session-sleep-timeout.test.ts), [container-r2-start.test.ts](../../src/__tests__/routes/container-r2-start.test.ts), [SettingsPanel.test.tsx](../../web-ui/src/__tests__/components/SettingsPanel.test.tsx), [SessionSection.test.tsx](../../web-ui/src/__tests__/components/settings/SessionSection.test.tsx), [preferences-hydration.test.tsx](../../web-ui/src/__tests__/components/preferences-hydration.test.tsx), [client.test.ts](../../web-ui/src/__tests__/api/client.test.ts)

**Status:** Implemented

---

### REQ-SESSION-015: Container Port-Readiness Gating with Pre-Warm Pre-Condition

**Intent:** A new container must bind its serving port quickly so Cloudflare's port-wait check succeeds, yet must refuse real terminal traffic until initial state restore and pre-warm are complete; the readiness gate sits between the port bind and the first accepted WebSocket upgrade.

**Applies To:** User

**Acceptance Criteria:**

1. The serving port binds within Cloudflare's container port-wait window even while initialization (R2 sync, MCP config merges) is still in progress. <!-- @impl: entrypoint.sh::TERMINAL_PID --> <!-- @manual: On a deployed cold start with delayed R2 initialization, confirm the serving port accepts health probes within the platform wait window. -->
2. The entrypoint writes an init-complete signal after initial sync and required agent setup, including tab-autostart configuration. A terminal clone loop does not gate this signal. <!-- @test: host/__tests__/entrypoint-pi-warmup-guard.test.js (guarded warm-up call from entrypoint.sh still reaches the init-flag write when it fails) --> <!-- @manual -->
3. Terminal pre-warm waits for initialization before starting the stamped Classic or Herdr surface; degraded startup becomes eligible at 130 seconds. The existing degraded fallback remains available only after any required R2 restore and managed-policy verification. <!-- @impl: host/src/server.ts::waitForInitFlag --> <!-- @manual: Verify delayed init after successful required restore and policy allows degraded prewarm at 130 seconds. Without verified required restore, verify no writer admission after the bound. -->
4. The host rejects terminal WebSocket upgrades with retriable close code 1013 and a warming reason until pre-warm registers. <!-- @impl: host/src/server.ts::terminalServiceReady --> <!-- @impl: host/src/terminal-ws.ts::attachTerminalConnectionHandler --> <!-- @test: host/__tests__/terminal-agent-events.test.js (REQ-SESSION-015 AC4: rejects an unregistered prewarm with 1013 then accepts after registration) -->
5. Pre-warm registration normally follows initialization; after the 130-second bound, degraded startup may register without requiring `initFlagObserved`, but never without a successful required restore and required managed-policy verification. <!-- @impl: host/src/server.ts::waitForInitFlag --> <!-- @manual: After verified prerequisites, confirm late init allows degraded prewarm with `/health.initFlagObserved=false`; absent or failed required restore must never admit the workspace. -->
6. Immutable or Exclusive policy verification failure or timeout prevents workspace admission and surfaces a distinct startup error. <!-- @impl: entrypoint.sh::run_managed_curation_startup --> <!-- @impl: host/src/server.ts::waitForInitFlag --> <!-- @test: host/__tests__/entrypoint-managed-curation.test.js (REQ-SESSION-015: a failed policy check prevents terminal release and cloning) --> <!-- @test: src/__tests__/routes/container-status.test.ts (REQ-SESSION-015: unverified managed policy reports %s without Ready) --> <!-- @impl: host/src/workspace-readiness.ts::workspaceStartupDecision --> <!-- @test: host/__tests__/workspace-readiness.test.js (REQ-SESSION-015: the fallback bypasses an init flag but not protected policy verification) -->
7. When the Host reports managed Classic Pi Code readiness, Ready requires a rendered input prompt from the live writer for the current generation and initial ticket. An open startup question blocks Ready; after it closes, the prompt must render again without further input. <!-- @impl: host/src/pi-web-runtime.ts::initialTerminalStartup --> <!-- @impl: image/pi-web/handoff-extension.ts::publishStartupQuestion --> <!-- @impl: image/pi-web/handoff-extension.ts::fenceEditor --> <!-- @impl: src/routes/container/status.ts::app --> <!-- @test: src/__tests__/routes/container-status.test.ts (REQ-SESSION-015 AC7: Code startup waits for current native readiness after terminal admission) --> <!-- @test: scripts/ci/smoke-pi-web-host-handoff.mjs (verifyInitialCodePrompt) --> <!-- @test: host/__tests__/pi-web-native-stop.test.js (REQ-SESSION-015 AC7: the writer publishes a fresh prompt render immediately after a question (${storage})) --> <!-- @test: host/__tests__/pi-web-native-stop.test.js (REQ-SESSION-015 AC7: a redirected lazy session directory cannot certify readiness) --> <!-- @test: host/__tests__/prewarm-orphan-expiry.test.js (REQ-SESSION-015 AC7: initial Code readiness fences ${outcome}) -->

**Constraints:**

- [Native startup question attachment](terminal.md#req-term-046-visible-terminal-startup-connection) can precede Ready.
- Managed Code readiness does not create an empty transcript just to report Ready. <!-- @impl: image/pi-web/handoff-extension.ts::sample --> <!-- @impl: host/src/pi-web-runtime.ts::initialTerminalStartup --> <!-- @test: scripts/ci/smoke-pi-web-host-handoff.mjs (verifyInitialCodePrompt) --> <!-- @test: host/__tests__/pi-web-native-stop.test.js (REQ-SESSION-015 AC7: the writer publishes a fresh prompt render immediately after a question (${storage})) -->
- Code readiness has a two-minute budget from PTY spawn. A first startup question opened before that deadline adds five minutes to the Start’s budget. Later questions can use the remaining time but cannot extend it. <!-- @impl: host/src/pi-web-runtime.ts::initialTerminalStartup --> <!-- @impl: image/pi-web/handoff-extension.ts::publishStartupQuestion --> <!-- @impl: src/routes/container/status.ts::app --> <!-- @test: host/__tests__/pi-web-native-stop.test.js (REQ-SESSION-015 AC7: a second startup question keeps the first opening time) --> <!-- @test: host/__tests__/prewarm-orphan-expiry.test.js (REQ-SESSION-015 AC7: initial Code readiness fences ${outcome}) -->
- A timed-out Start requires Stop before retry and cannot be revived by late readiness. <!-- @impl: host/src/pi-web-runtime.ts::initialTerminalStartup --> <!-- @test: host/__tests__/prewarm-orphan-expiry.test.js (REQ-SESSION-015 AC7: initial Code readiness fences ${outcome}) -->
- Required R2 restore failure blocks readiness, including at the host’s 130-second degraded-start bound.
- Herdr also requires configured bootstrap detection; legacy Classic readiness retains first-output settlement. Managed Classic Pi Code readiness is stricter than PTY admission.
- Best-effort setup failures before the init-complete flag cannot abort the entrypoint.

**Priority:** P0

**Dependencies:** [REQ-STOR-004](storage.md#req-stor-004-initial-sync-restores-files-on-container-start)

**Verification:** Automated: [entrypoint-pi-warmup-guard.test.js](../../host/__tests__/entrypoint-pi-warmup-guard.test.js), [terminal-ws.test.ts](../../src/__tests__/routes/terminal-ws.test.ts), [terminal-agent-events.test.js](../../host/__tests__/terminal-agent-events.test.js), [workspace-readiness.test.js](../../host/__tests__/workspace-readiness.test.js), [entrypoint-managed-curation.test.js](../../host/__tests__/entrypoint-managed-curation.test.js), [container-status.test.ts](../../src/__tests__/routes/container-status.test.ts), [prewarm-orphan-expiry.test.js](../../host/__tests__/prewarm-orphan-expiry.test.js); Manual: [Startup and packaged image record acceptance](../../documentation/lanes/container.md#startup-and-packaged-image-record-acceptance)

**Status:** Implemented

---

### REQ-SESSION-249: Startup port checks before restore

**Intent:** Avoid delaying managed Pi startup without admitting Operator attachments before the terminal is listening.

**Applies To:** User

**Acceptance Criteria:**

1. Managed Pi starts initial R2 restore only after the concurrent terminal port check and certificate trust preparation have both finished. <!-- @impl: entrypoint.sh::probe_terminal_port --> <!-- @impl: entrypoint.sh::run_initial_r2_restore --> <!-- @test: host/__tests__/entrypoint-enterprise-ca-copilot.test.js (REQ-SESSION-249 AC1: managed Pi overlaps the port probe with trust setup but joins both before restore) -->
2. Operator attachment restore requires a confirmed terminal port bind. <!-- @impl: entrypoint.sh::restore_operator_attachments --> <!-- @test: host/__tests__/entrypoint-enterprise-ca-copilot.test.js (REQ-SESSION-249 AC2: an unbound port still blocks Operator attachments) -->

**Constraints:** A port timeout logs a warning but does not block managed Pi's initial R2 restore. <!-- @impl: entrypoint.sh::probe_terminal_port --> <!-- @impl: entrypoint.sh::run_initial_r2_restore --> <!-- @test: host/__tests__/entrypoint-enterprise-ca-copilot.test.js (REQ-SESSION-249 AC1: managed Pi overlaps the port probe with trust setup but joins both before restore) -->

**Priority:** P0

**Dependencies:** [REQ-SESSION-015](#req-session-015-container-port-readiness-gating-with-pre-warm-pre-condition)

**Verification:** Automated: [entrypoint-enterprise-ca-copilot.test.js](../../host/__tests__/entrypoint-enterprise-ca-copilot.test.js)

**Status:** Implemented

---

### REQ-SESSION-246: Packaged Pi extension cache construction

**Intent:** The image packages the complete pre-transpiled Pi extension cache and fails closed on incomplete cache construction.

**Applies To:** User

**Acceptance Criteria:**

1. The image warms managed Pi extension entrypoints and local TypeScript files at their runtime paths. Package settings come from the preseed dependency manifest; native JavaScript entries are verified as native imports, not transpile artifacts. <!-- @impl: Dockerfile::PI_WARM_PACKAGES --> <!-- @impl: scripts/verify-pi-lockstep.mjs::warmAndVerifyJitiEntrypoints --> <!-- @manual -->
2. The image build fails if the transpile cache is empty, a required extension fails to load, or fresh-process replay fails to verify cache reuse. <!-- @impl: Dockerfile::todo_loop_hit --> <!-- @impl: scripts/verify-pi-lockstep.mjs::warmAndVerifyJitiEntrypoints --> <!-- @manual -->

**Constraints:**

Runtime readiness remains governed by [REQ-SESSION-015](#req-session-015-container-port-readiness-gating-with-pre-warm-pre-condition); extracting image-construction criteria changes none of its gates.

**Priority:** P0

**Dependencies:** [REQ-STOR-004](storage.md#req-stor-004-initial-sync-restores-files-on-container-start), [REQ-SESSION-015](#req-session-015-container-port-readiness-gating-with-pre-warm-pre-condition)

**Verification:** Manual: [Startup and packaged image record acceptance](../../documentation/lanes/container.md#startup-and-packaged-image-record-acceptance)

**Status:** Implemented

---

### REQ-SESSION-016: User timezone propagated from preferences to container env

**Intent:** The capture pipeline and any other consumer of the user's timezone setting inside the container must receive the user's IANA timezone choice without manual env-var configuration; the preference is set via the preferences API and persists across restarts.

**Applies To:** User

**Acceptance Criteria:**

1. The preferences endpoint accepts an optional user-timezone field (valid IANA timezone string, max 64 characters); invalid zones are rejected with a validation error. <!-- @test: src/__tests__/routes/preferences.test.ts (REQ-SESSION-016 AC1: rejects over-64-character timezone without changing saved preferences) --> <!-- @impl: src/routes/preferences.ts::isValidIanaTz --> <!-- @test: src/__tests__/routes/preferences.test.ts (Preferences Routes) -->
2. The session persistently stores the user's timezone preference. <!-- @test: src/__tests__/routes/preferences.test.ts (Preferences Routes) --> <!-- @manual -->
3. Subsequent container starts inject the saved timezone into the container environment. Without a saved timezone, startup leaves the container's existing timezone in place; capture fallback is owned by [REQ-MEM-010](memory.md#req-mem-010-memory-capture-hook-plumbing). <!-- @test: src/__tests__/routes/container-lifecycle.test.ts (REQ-SESSION-016 AC3: Start consumes saved timezone %s without inventing an absent override) --> <!-- @impl: src/container/container-env.ts::buildEnvVars --> <!-- @test: src/__tests__/container/container-env.test.ts (buildEnvVars (REQ-SESSION-016 AC3) / REQ-MEM-010 AC4 (USER_TIMEZONE feeds capture pipeline)) -->
4. A timezone change takes effect on the next session start (no live re-injection into a running container). <!-- @test: src/__tests__/routes/preferences.test.ts (REQ-SESSION-016 AC4: saving a timezone for a running session does not contact its container) --> <!-- @impl: src/container/container-env.ts::applyPrefsOnRestart --> <!-- @test: src/__tests__/container/container-env.test.ts (buildEnvVars (REQ-SESSION-016 AC3) / REQ-MEM-010 AC4 (USER_TIMEZONE feeds capture pipeline)) -->
5. On Dashboard mount, the frontend reads the browser's IANA timezone and updates the stored preference (best-effort) when the resolved zone differs; a failed update never blocks the mount. <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-SESSION-016 AC5: Dashboard mount sends the browser timezone and stays usable after rejection) --> <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @test: web-ui/src/__tests__/lib/timezone-sync.test.ts (syncBrowserTimezone (REQ-SESSION-016 AC5)) -->

**Constraints:**

- Validation uses a runtime IANA-zone round-trip.
- The field is optional. An absent preference does not reject startup.

**Priority:** P1

**Dependencies:** [REQ-SESSION-014](#req-session-014-user-configurable-auto-sleep-timeout-in-settings)

**Verification:** Automated: [preferences.test.ts](../../src/__tests__/routes/preferences.test.ts), [container-env.test.ts](../../src/__tests__/container/container-env.test.ts), [timezone-sync.test.ts](../../web-ui/src/__tests__/lib/timezone-sync.test.ts), [container-lifecycle.test.ts](../../src/__tests__/routes/container-lifecycle.test.ts), [Dashboard.test.tsx](../../web-ui/src/__tests__/components/Dashboard.test.tsx); Manual: [Session policy and preference record acceptance](../../documentation/lanes/container.md#session-policy-and-preference-record-acceptance)

**Status:** Implemented

---

### REQ-SESSION-017: Container health and startup-status API

**Intent:** The dashboard needs a non-blocking way to learn whether a user's container is up and, while it is coming up, how far through initialization it has progressed, so the loading experience reflects real container state instead of a fixed timer.

**Applies To:** User

**Acceptance Criteria:**

1. Health inspection reports whether the user's container is running and healthy, returning metrics on success and an error with 500 when the health check fails. <!-- @impl: src/routes/container/status.ts::app --> <!-- @test: src/__tests__/routes/container-status.test.ts (Container Status Routes) -->
2. Startup-status inspection returns the current initialization stage, 0-to-100 progress and a human-readable message. A Host that supports inventory deferral skips inventory on startup probes. <!-- @impl: host/src/request-router.ts::createRequestHandler --> <!-- @test: host/__tests__/request-router.test.js (REQ-SESSION-017: startup health reports readiness without scanning repository inventory) --> <!-- @impl: src/routes/container/status.ts::app --> <!-- @test: src/__tests__/routes/container-status.test.ts (GET /container/startup-status) -->
3. Startup status distinguishes stopped, starting, syncing, verifying, mounting, and ready. Ready requires the workspace's service checks and the same running D1 generation without an active shutdown fence after those checks. <!-- @test: src/__tests__/routes/container-status.test.ts (does not publish Ready after the running workspace starts its graceful save) --> <!-- @impl: src/routes/container/status.ts::app --> <!-- @impl: src/routes/container/status.ts::ownsReady --> <!-- @test: src/__tests__/routes/container-status.test.ts (GET /container/startup-status) --> <!-- @test: src/__tests__/routes/container-status.test.ts (REQ-SESSION-018 AC4: readiness from an old run does not mark its replacement ready) --> <!-- @test: src/__tests__/routes/container-status.test.ts (reports restore progress until the Host opens terminal admission, even if the session list already responds) --> For Vibe, a restored, admitting Host can begin Chat attachment without waiting for parked Terminal output. Browser Open still requires the confirmed Chat writer and loaded conversation. <!-- @test: src/__tests__/routes/container-status.test.ts (releases Vibe startup to the Chat attachment after restore without waiting for Terminal output) -->
4. Failed initial R2 sync reports an error stage and sync error while terminal service is unavailable. After verified restore, a pending, active, or failed save does not block first readiness. The workspace gate still applies; verifying, mounting, and ready responses retain save details supplied by the Host. <!-- @impl: src/routes/container/status.ts::app --> <!-- @test: src/__tests__/routes/container-status.test.ts (REQ-SESSION-017 AC4: Terminal retains a failed save while prewarming) --> <!-- @impl: src/routes/container/status.ts::buildSyncFailedResponse --> <!-- @test: src/__tests__/routes/container-status.test.ts (returns error stage when sync failed during startup) --> <!-- @impl: src/routes/container/status.ts::buildReadyResponse --> <!-- @test: src/__tests__/routes/container-status.test.ts (REQ-SESSION-017 AC4: current Host blocks failed restore and preserves later sync failure in Ready) --> <!-- @test: src/__tests__/routes/container-status.test.ts (keeps %s startup nonfatal after verified restore with a %s save) -->
5. A transient private health or sessions probe failure remains retryable as `starting` or `verifying`. <!-- @impl: src/routes/container/status.ts::app --> <!-- @test: src/__tests__/routes/container-status.test.ts (keeps startup retryable when the health fetch rejects during boot) --> <!-- @test: src/__tests__/routes/container-status.test.ts (keeps terminal verification retryable when the sessions fetch rejects) -->
6. Another unexpected startup-status computation failure is caught and returned as an error stage rather than propagating an unhandled 500. <!-- @impl: src/routes/container/status.ts::app --> <!-- @test: src/__tests__/routes/container-status.test.ts (returns error stage on unexpected exception) --> <!-- @manual -->
7. Skipped sync (no R2 credentials) still reaches `ready` with its reason. <!-- @impl: src/routes/container/status.ts::buildReadyResponse --> <!-- @test: src/__tests__/routes/container-status.test.ts (returns ready stage with skipped message when sync skipped) -->

**Constraints:**

- Startup status omits authenticated email; the profile already exposes it to the owner. <!-- @impl: src/routes/container/status.ts::app --> <!-- @test: src/__tests__/routes/container-status.test.ts (REQ-SESSION-017: startup status omits the authenticated email) -->

- A D1-confirmed stop returns `stopped` with its generation and `confirmedStopped: true`. Startup polling hands a matching stop back to the session list. <!-- @impl: web-ui/src/stores/session.ts::startSession --> <!-- @impl: src/routes/container/status.ts::app --> <!-- @impl: web-ui/src/api/client.ts::startSession --> <!-- @test: src/__tests__/routes/container-status.test.ts (REQ-SESSION-017 AC3: reports a D1-confirmed stop even if the SDK still reports running) --> <!-- @test: web-ui/src/__tests__/api/client.test.ts (REQ-SESSION-017 AC3: releases Start polling after a same-generation confirmed stop) -->
- Start acknowledgement has a deadline covering the request, response body and subsequent unconfirmed polling. Without a claim, expiry or terminal Ready/Error returns control to the authoritative session list. <!-- @impl: web-ui/src/stores/session.ts::startSession --> <!-- @test: web-ui/src/__tests__/api/client.test.ts (REQ-SESSION-018 AC4: does not complete Start from %s) --> <!-- @impl: web-ui/src/api/client.ts::startSession --> <!-- @test: web-ui/src/__tests__/api/client.test.ts (REQ-SESSION-017 AC3: an unacknowledged Start releases despite repeated successful stopped reads) --> <!-- @test: web-ui/src/__tests__/api/client.test.ts (REQ-SESSION-017: a stalled Start response body expires and late acknowledgement cannot resume polling) --> <!-- @test: web-ui/src/__tests__/api/client.test.ts (REQ-SESSION-017: Error without an acknowledged Start requests authoritative reconciliation) --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (REQ-SESSION-017: Error after a lost Start acknowledgement reloads authoritative session state) -->
- A failed SDK state read still returns unconfirmed `stopped`; known non-running SDK state and unavailable startup services remain retryable.
- `syncing` represents initial sync progress, `verifying` waits for the terminal service after sync, and `mounting` waits for Classic/Herdr prewarm or editor readiness.

**Priority:** P1

**Dependencies:** [REQ-SESSION-015](#req-session-015-container-port-readiness-gating-with-pre-warm-pre-condition)

**Verification:** Automated: [Host request router](../../host/__tests__/request-router.test.js), [container-status.test.ts](../../src/__tests__/routes/container-status.test.ts), [client.test.ts](../../web-ui/src/__tests__/api/client.test.ts), [session.test.ts](../../web-ui/src/__tests__/stores/session.test.ts); Manual: [Session policy and preference record acceptance](../../documentation/lanes/container.md#session-policy-and-preference-record-acceptance)

**Status:** Implemented

---

<a id="req-session-018-persisted-status-is-authoritative-on-container-exit"></a>
### REQ-SESSION-018: D1 lifecycle evidence is generation-fenced

**Intent:** D1 is the shared lifecycle authority, while the Durable Object owns process control and may project only observations belonging to its assigned execution generation.

**Applies To:** System (session lifecycle)

**Acceptance Criteria:**

1. Persisted backend lifecycle is exactly `stopped`, `starting`, `running`, `unreachable`, or `stopping`; ACTIVE and IDLE are never persisted. <!-- @test: src/__tests__/lib/session-d1-lifecycle.test.ts (AC2/4: database rejects invalid authority update %s without changing the row) --> <!-- @impl: src/lib/session-repository.ts::SessionLifecycleState --> <!-- @impl: web-ui/src/lib/session-presentation.ts::terminalPresentation -->
2. Creating a session inserts a complete D1 row in `stopped`; only an accepted Start advances its lifecycle generation and enters `starting`. <!-- @test: src/__tests__/lib/session-authority-outcomes.test.ts (REQ-SESSION-001 AC3 / REQ-SESSION-018 AC2: optional creation survives a new repository instance with owner isolation) --> <!-- @test: src/__tests__/lib/session-authority-outcomes.test.ts (REQ-SESSION-018 AC3/5: stale generation and non-increasing sequence leave the durable projection unchanged) --> <!-- @impl: src/lib/session-repository.ts::create --> <!-- @impl: src/lib/session-repository.ts::start -->
3. Runtime projection accepts a write only when its generation matches and its observation sequence is greater than the last accepted sequence. <!-- @test: src/__tests__/lib/session-authority-outcomes.test.ts (REQ-SESSION-018 AC3/5: stale generation and non-increasing sequence leave the durable projection unchanged) --> <!-- @impl: src/lib/session-repository.ts::project -->
4. Delayed startup and runtime callbacks retain their original generation; they cannot mark a replacement running, mutate its lifecycle, or recreate a deleted record. <!-- @impl: src/container/container-lifecycle.ts::onStart --> <!-- @impl: src/routes/container/status.ts::ownsReady --> <!-- @test: src/__tests__/routes/container-status.test.ts (REQ-SESSION-018 AC4: readiness from an old run does not mark its replacement ready) --> <!-- @impl: web-ui/src/api/client.ts::startSession --> <!-- @test: web-ui/src/__tests__/api/client.test.ts (REQ-SESSION-018 AC4: a cancelled startup poll cannot complete after a replacement begins) --> <!-- @test: web-ui/src/__tests__/api/client.test.ts (REQ-SESSION-018 AC4: does not complete Start from %s) --> <!-- @impl: web-ui/src/stores/session.ts::startSession --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (REQ-SESSION-018 AC4: a late Ready cannot override accepted $lifecycle authority) --> <!-- @test: src/__tests__/lib/session-authority-outcomes.test.ts (REQ-SESSION-018 AC4: startup readiness cannot write after termination has claimed the run) --> <!-- @test: src/__tests__/routes/container-lifecycle.test.ts (REQ-SESSION-018 AC4: a delayed Destroy cannot stop the replacement) --> <!-- @test: src/__tests__/container/session-stop.test.ts (quiesces a late native launch before %s can release ownership) --> <!-- @test: src/__tests__/lib/session-authority-outcomes.test.ts (REQ-SESSION-018 AC4 / REQ-SESSION-028 AC4: retained stopped row restarts and Delete fences late writers) --> <!-- @impl: src/container/container-metrics.ts::captureMetricsExecution --> <!-- @impl: src/lib/session-repository.ts::project --> <!-- @impl: src/lib/session-repository.ts::deleteConfirmed --> <!-- @impl: web-ui/src/stores/session-polling.ts::refreshSessionStatusesOnce --> <!-- @impl: web-ui/src/stores/session.ts::loadSessions -->
5. Every accepted mutation advances a response revision used with generation to order API responses. <!-- @test: src/__tests__/lib/session-authority-outcomes.test.ts (REQ-SESSION-018 AC3/5: stale generation and non-increasing sequence leave the durable projection unchanged) --> <!-- @impl: src/lib/session-repository.ts::project --> <!-- @impl: src/lib/session-repository.ts::start --> <!-- @impl: web-ui/src/lib/session-presentation.ts::applyOrderedProjection --> <!-- @impl: src/lib/session-repository.ts::updateMutable --> <!-- @test: src/__tests__/lib/session-authority-outcomes.test.ts (REQ-SESSION-001: mutable metadata preserves creation identity and workspace choices) --> <!-- @test: src/__tests__/lib/session-authority-outcomes.test.ts (REQ-SESSION-018 AC5: accepted boundary, Stop and exit transitions advance durable response revisions) -->
6. A zero-change or ambiguous D1 result is not ownership proof; exceptional mutation reconciliation uses one bounded read and remains fail closed. <!-- @test: src/__tests__/lib/session-d1-lifecycle.test.ts (REQ-SESSION-018 AC6: ambiguous write with %s reconciliation performs one bounded read) --> <!-- @test: src/__tests__/lib/session-d1-lifecycle.test.ts (reconciles a lost write acknowledgement idempotently; unreadable D1 grants no authority) --> <!-- @impl: src/lib/session-repository.ts::reconcileRuntime --> <!-- @impl: src/lib/session-repository.ts::claimUnreachableTermination -->
7. Only a generation-fenced positive process-exit monitor observation or confirmed native destruction writes `stopped`; transport failure, D1 failure, signal acceptance, elapsed time, an owner read, or SDK state does not. Uncertain exit preserves `stopping` and termination ownership. <!-- @impl: src/container/container-lifecycle.ts::stopSession --> <!-- @impl: src/container/container-lifecycle.ts::confirmMonitoredExit --> <!-- @impl: src/container/index.ts::monitorExistingRuntime --> <!-- @impl: src/lib/session-repository.ts::confirmStopped --> <!-- @test: src/__tests__/lib/session-d1-lifecycle.test.ts (REQ-SESSION-035: aged Stop ownership remains fenced until its current-generation exit is confirmed) --> <!-- @test: src/__tests__/container/session-stop.test.ts (ordinary Stop late native exit confirmation) --> <!-- @test: src/__tests__/lib/session-d1-lifecycle.test.ts (REQ-SESSION-018/040: durable native exit cannot borrow a replacement Stop intent) -->

**Constraints:**

- D1 owns shared lifecycle truth. A confirmed recovery refusal may require a separate bounded authority read before the expiry claim under [REQ-SESSION-024 AC2](#req-session-024-recovery-deadline-and-termination-intent-are-durable).
- The Durable Object retains SDK/process identity, assigned generation, observation sequence and schedules, but not competing lifecycle business truth.

**Priority:** P0

**Dependencies:** [REQ-SESSION-001](#req-session-001-session-creation-with-name-and-agent-type)

**Verification:** Automated: [session.test.ts](../../web-ui/src/__tests__/stores/session.test.ts), [session-authority-outcomes.test.ts](../../src/__tests__/lib/session-authority-outcomes.test.ts), [session-d1-lifecycle.test.ts](../../src/__tests__/lib/session-d1-lifecycle.test.ts)

**Status:** Implemented

---

### REQ-SESSION-033: Start callbacks preserve lifecycle ownership

**Intent:** Repeated or delayed start callbacks cannot disturb the current session lifecycle.

**Applies To:** System (session lifecycle)

**Acceptance Criteria:**

1. A replay for an already-running generation preserves established lifecycle ownership. <!-- @impl: src/container/container-lifecycle.ts::onStart --> <!-- @test: src/__tests__/container-metrics.test.ts (preserves generation ownership and idle baseline on a duplicate onStart) -->
2. Stale or stopping start callbacks cannot clear lifecycle ownership or re-arm lifecycle work. <!-- @test: src/__tests__/routes/terminal-native-pi-authority.test.ts (REQ-SESSION-033: fresh-start completion preserves a newer shutdown when durable fencing fails) --> <!-- @test: src/__tests__/routes/terminal-native-pi-authority.test.ts (REQ-SESSION-033: stale fresh-start handoff cannot clear an assigned generation shutdown fence) --> <!-- @test: src/__tests__/routes/terminal-native-pi-authority.test.ts (REQ-SESSION-033: %s onStart preserves the %s shutdown fence and sealed principal) --> <!-- @impl: src/container/container-lifecycle.ts::onStart --> <!-- @test: src/__tests__/container-metrics.test.ts (rejects a stale onStart replay without clearing shutdown ownership) --> <!-- @test: src/__tests__/container-metrics.test.ts (rejects a stopping onStart callback without clearing shutdown ownership) -->

**Constraints:** Same-generation replays and rejected stale or stopping callbacks do not project lifecycle transitions.

**Priority:** P0

**Dependencies:** [REQ-SESSION-018](#req-session-018-d1-lifecycle-evidence-is-generation-fenced)

**Verification:** Automated: [container-metrics.test.ts](../../src/__tests__/container-metrics.test.ts), [terminal-native-pi-authority.test.ts](../../src/__tests__/routes/terminal-native-pi-authority.test.ts)

**Status:** Implemented

---

### REQ-SESSION-035: Stale stopping retains ownership until confirmed exit

**Intent:** An interrupted Stop request remains visible and retryable without declaring a possibly live workload stopped.

**Applies To:** System (session lifecycle)

**Acceptance Criteria:**

1. An owner batch-status read leaves `stopping` sessions in `stopping` regardless of age; it cannot turn elapsed time or SDK state into process-exit evidence. <!-- @impl: src/routes/session/lifecycle.ts::app --> <!-- @test: src/__tests__/routes/session.test.ts (REQ-SESSION-035: old stopping remains owner-scoped and retains managed-mutation ownership without exit evidence) -->
2. Old `stopping` rows retain termination and unreachable ownership, editor readiness, revision and transition reason until positive exit confirmation for their generation. <!-- @impl: src/lib/session-repository.ts::confirmStopped --> <!-- @impl: src/container/container-lifecycle.ts::confirmMonitoredExit --> <!-- @test: src/__tests__/lib/session-d1-lifecycle.test.ts (REQ-SESSION-035: aged Stop ownership remains fenced until its current-generation exit is confirmed) --> <!-- @test: src/__tests__/container/index.test.ts (confirms a running session only when its attached process monitor resolves) -->
3. A stopping row keeps managed-mutation ownership and cannot claim a replacement Start; other owners and lifecycle states remain unchanged. <!-- @impl: src/lib/session-helpers.ts::hasOwningSessionContainer --> <!-- @impl: src/lib/session-repository.ts::start --> <!-- @test: src/__tests__/routes/session.test.ts (REQ-SESSION-035: old stopping remains owner-scoped and retains managed-mutation ownership without exit evidence) --> <!-- @test: src/__tests__/lib/session-d1-lifecycle.test.ts (REQ-SESSION-035: aged Stop ownership remains fenced until its current-generation exit is confirmed) -->

4. After DO acceptance, Stop’s claim, Protected Action cancellation, bounded teardown and D1 exit confirmation are caller-independent; late native success reconciles durable captured owner/generation/intent without extending the call deadline. <!-- @impl: src/container/index.ts::recordNativeStopExit --> <!-- @test: src/__tests__/container/session-stop.test.ts (ordinary Stop late native exit confirmation) --> <!-- @impl: src/container/index.ts::container --> <!-- @impl: src/container/container-lifecycle.ts::stopSession --> <!-- @test: src/__tests__/container/session-stop.test.ts (protects the entire Stop when the caller disconnects during %s I/O) -->
5. Before DO acceptance the Worker does not claim `stopping`. <!-- @impl: src/routes/session/lifecycle.ts::app --> <!-- @test: src/__tests__/routes/session.test.ts (REQ-SESSION-035: an RPC rejected before DO acceptance cannot leave a Worker-owned stopping claim) -->

**Constraints:**

- No age-only existing-record repair, migration or new recovery scheduler.
- Explicit owner Stop retry uses current D1 authority.
- Stale duration is diagnostic, not authority to clear a termination intent.
- Browser-independent completion does not promise automatic recovery across DO crashes or persistent D1 outages.
- Existing final notification drain, authenticated final sync and teardown deadlines remain unchanged.

**Priority:** P0

**Dependencies:** [REQ-SESSION-018](#req-session-018-d1-lifecycle-evidence-is-generation-fenced), [REQ-SESSION-011](#req-session-011-graceful-shutdown-with-final-sync)

**Verification:** Automated: [session.test.ts](../../src/__tests__/routes/session.test.ts), [session-d1-lifecycle.test.ts](../../src/__tests__/lib/session-d1-lifecycle.test.ts), [session-stop.test.ts](../../src/__tests__/container/session-stop.test.ts)

**Status:** Implemented

---

### REQ-SESSION-042: Same-generation Stop retry authority

**Intent:** Explicit Stop retries recover the original termination intent without repeating completed teardown or affecting a replacement workload.

**Applies To:** System (session lifecycle)

**Acceptance Criteria:**

1. Stop retry after coordinator reconstruction, operational identity cleanup or transient D1 failure reuses the same generation's current termination intent. <!-- @test: src/__tests__/container/session-stop.test.ts (ordinary Stop late native exit confirmation) --> <!-- @impl: src/container/container-lifecycle.ts::stopSession --> <!-- @test: src/__tests__/container/session-stop.test.ts (finishes the claimed Stop after caller loss and erased operational identity, preserving the session for restart) --> <!-- @test: src/__tests__/container/session-stop.test.ts (retains stopping when D1 confirmation fails and completes after recovery with a new coordinator) --> <!-- @test: src/__tests__/container/session-stop.test.ts (retains the same intent while retrying a reconstructed stopping generation) -->
2. Retry after confirmed completion succeeds idempotently without another teardown. <!-- @impl: src/container/container-lifecycle.ts::stopSession --> <!-- @test: src/__tests__/container/session-stop.test.ts (treats a retry after a lost successful response as already completed) -->
3. Stop retry rejects a mismatched owner/session identity, replacement lifecycle generation or differently pinned termination intent without terminating another workload. <!-- @test: src/__tests__/container/session-stop.test.ts (ordinary Stop late native exit confirmation) --> <!-- @impl: src/container/index.ts::container --> <!-- @impl: src/container/container-lifecycle.ts::stopSession --> <!-- @test: src/__tests__/container/session-stop.test.ts (rejects a termination intent pinned to a different generation without changing ownership) --> <!-- @test: src/__tests__/container/session-stop.test.ts (rejects a stale retry without terminating a replacement generation) --> <!-- @test: src/__tests__/container/session-stop.test.ts (rejects an owner/session address mismatch without claiming or terminating either session) -->
4. For the same queued Hermes shutdown generation, the coordinator retries only a definitively failed save or a confirmed refusal before sync dispatch. An unconfirmed outcome, including a timeout after dispatch or a missing acknowledgement, cannot authorize another save. <!-- @impl: host/src/request-router.ts::createRequestHandler --> <!-- @test: host/__tests__/final-sync-endpoint.test.js (REQ-SESSION-043: authenticated final sync observes the launch outcome) --> <!-- @impl: src/container/index.ts::saveAndMergeHermes --> <!-- @impl: src/container/session-shutdown-queue.ts::acceptShutdown --> <!-- @test: src/__tests__/routes/session-shutdown.test.ts (REQ-SESSION-043: final save automatically retries a definitive %s) --> <!-- @test: src/__tests__/routes/session-shutdown.test.ts (REQ-SESSION-043: an unbound Hermes startup result cannot certify a save) --> <!-- @test: src/__tests__/routes/session-shutdown.test.ts (REQ-SESSION-043: unconfirmed final sync (%s) uses the saved snapshot without replay) -->

**Constraints:**

- No age-only existing-record repair, migration or new recovery scheduler.
- Explicit owner Stop retry uses current D1 authority.
- Stale duration is diagnostic, not authority to clear a termination intent.
- Browser-independent completion does not promise automatic recovery across DO crashes or persistent D1 outages.
- Existing final notification drain, authenticated final sync and teardown deadlines remain unchanged.

**Priority:** P0

**Dependencies:** [REQ-SESSION-035](#req-session-035-stale-stopping-retains-ownership-until-confirmed-exit), [REQ-SESSION-018](#req-session-018-d1-lifecycle-evidence-is-generation-fenced), [REQ-SESSION-011](#req-session-011-graceful-shutdown-with-final-sync)

**Verification:** Automated: [session-stop.test.ts](../../src/__tests__/container/session-stop.test.ts), [queued save retry and refusal](../../src/__tests__/routes/session-shutdown.test.ts), [Host final-sync receipts](../../host/__tests__/final-sync-endpoint.test.js)

**Status:** Implemented

---

### REQ-SESSION-037: Dashboard navigation remains available during startup

**Intent:** Leaving a session's startup progress selects a usable dashboard without canceling or taking ownership of background startup.

**Applies To:** User (desktop and mobile)

**Acceptance Criteria:**

1. Browser Back to the dashboard and the dashboard button render usable dashboard controls during session start/resume without requiring a page reload. <!-- @impl: web-ui/src/components/TerminalArea.tsx::TerminalArea --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (preserves startup navigation at %s px via %s through background %s) -->
2. An initializing terminal session cannot suppress an explicitly selected dashboard, including when that session is not selected. <!-- @impl: web-ui/src/components/TerminalArea.tsx::TerminalArea --> <!-- @test: web-ui/src/__tests__/components/TerminalArea.test.tsx (REQ-SESSION-037: renders the selected dashboard while a %s terminal retains startup progress) --> <!-- @test: web-ui/src/__tests__/components/TerminalArea.test.tsx (REQ-SESSION-037: another initializing session cannot hide the dashboard as background startup completes or fails) -->
3. Dashboard navigation does not issue Stop, duplicate Start or prematurely dismiss session readiness. <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @impl: web-ui/src/components/TerminalArea.tsx::TerminalArea --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (preserves startup navigation at %s px via %s through background %s) -->
4. Returning to the session restores its owned startup/progress or ready surface. <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @impl: web-ui/src/components/TerminalArea.tsx::TerminalArea --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (preserves startup navigation at %s px via %s through background %s) -->
5. Background startup completion or failure does not hide the selected dashboard or steal navigation ownership. <!-- @impl: web-ui/src/components/TerminalArea.tsx::TerminalArea --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (preserves startup navigation at %s px via %s through background %s) -->
6. Existing VS Code and MultiView workspace behavior remains intact. <!-- @impl: web-ui/src/components/TerminalArea.tsx::TerminalArea --> <!-- @test: web-ui/src/__tests__/components/TerminalArea.test.tsx (keeps Dashboard mounted while a VS Code session initializes) --> <!-- @test: web-ui/src/__tests__/components/TerminalArea.test.tsx (REQ-TERM-012: does not clear a pending MultiView workspace before the terminal transition renders it) -->


**Constraints:**

- Keep the existing view transitions, startup protocol and workspace ownership.
- No router redesign or backend lifecycle change for navigation.

**Priority:** P0

**Dependencies:** [REQ-SESSION-010](#req-session-010-session-lifecycle-is-observable-from-one-d1-projection)

**Verification:** Automated: [Layout.test.tsx](../../web-ui/src/__tests__/components/Layout.test.tsx), [TerminalArea.test.tsx](../../web-ui/src/__tests__/components/TerminalArea.test.tsx)

**Status:** Implemented

---

### REQ-SESSION-034: Durable idle baseline survives coordinator reconstruction

**Intent:** A reconstructed coordinator cannot stop a healthy no-input container from invalid or unavailable startup timing evidence.

**Applies To:** System (session lifecycle)

**Acceptance Criteria:**

1. For no-input idle timing, enforcement reuses a valid durable container-start reference after coordinator reconstruction; absent or invalid references initialize one durable fallback. <!-- @impl: src/container/container-metrics.ts::collectMetrics --> <!-- @test: src/__tests__/container-metrics.test.ts (persists one fallback baseline across a second coordinator reconstruction) --> <!-- @test: src/__tests__/container-metrics.test.ts (replaces non-finite persisted startup baselines) -->
2. Unreadable or unpersistable no-input timing evidence skips idle termination while observation and polling continue. <!-- @impl: src/container/container-metrics.ts::collectMetrics --> <!-- @test: src/__tests__/container-metrics.test.ts (does not authorize idle stopping when fallback baseline persistence fails) --> <!-- @test: src/__tests__/container-metrics.test.ts (keeps host transport healthy when startup-reference storage cannot be read) -->

**Constraints:** A valid expired idle reference remains eligible for termination under [REQ-SESSION-004](#req-session-004-idle-containers-sleep-after-configurable-timeout). <!-- @test: src/__tests__/container-metrics.test.ts (REQ-SESSION-004/034: valid input enforces its 1h deadline with %s startup timing) -->

**Priority:** P0

**Dependencies:** [REQ-SESSION-004](#req-session-004-idle-containers-sleep-after-configurable-timeout), [REQ-SESSION-005](#req-session-005-input-based-idle-detection)

**Verification:** Automated: [container-metrics.test.ts](../../src/__tests__/container-metrics.test.ts)

**Status:** Implemented

---

### REQ-SESSION-019: Final-sync drain endpoint authentication

**Intent:** Every Durable-Object-side final-sync request uses the existing container bearer, including the [queued Hermes save](#req-session-043-queued-graceful-shutdown-and-memory-recovery).

**Applies To:** User

**Acceptance Criteria:**

1. Every drain request authenticates with the container token; missing credentials suppress the request. <!-- @impl: src/container/container-lifecycle.ts::destroy --> <!-- @impl: src/container/container-metrics.ts::drainFinalSync --> <!-- @test: src/__tests__/container/index.test.ts (REQ-SESSION-011: the final-sync drain authenticates with the container token captured BEFORE the storage clear (401 regression)) --> <!-- @test: src/__tests__/container/index.test.ts (REQ-SESSION-019 AC1: missing token emits no outgoing request and leaves a readable bounded teardown audit) --> <!-- @test: src/__tests__/container/container-metrics-drain.test.ts (sends the stored container token as a Bearer header on the drain request) --> <!-- @test: src/__tests__/container/container-metrics-drain.test.ts (REQ-SESSION-019 AC1: %s credentials suppress the request and retain a bounded audit) --> <!-- @test: src/__tests__/container/container-metrics-drain.test.ts (REQ-SESSION-019 AC1: a late credential read cannot issue a request after the drain budget) -->
2. In teardown, missing credentials record a bounded audit; audit storage cannot hold the drain open. <!-- @impl: src/container/container-lifecycle.ts::drainFinalSyncAudited --> <!-- @test: src/__tests__/container/index.test.ts (REQ-SESSION-019 AC1: missing token emits no outgoing request and leaves a readable bounded teardown audit) --> <!-- @test: src/__tests__/container/container-metrics-drain.test.ts (REQ-SESSION-019 AC1: %s credentials suppress the request and retain a bounded audit) --> <!-- @test: src/__tests__/container/container-metrics-drain.test.ts (REQ-SESSION-019 AC1: %s audit storage cannot wedge the best-effort drain) -->

**Constraints:** None.

**Priority:** P0

**Dependencies:** [REQ-SESSION-011](#req-session-011-graceful-shutdown-with-final-sync)

**Verification:** Automated: [container-metrics-drain.test.ts](../../src/__tests__/container/container-metrics-drain.test.ts), [index.test.ts](../../src/__tests__/container/index.test.ts)

**Status:** Implemented

---

<a id="req-session-020-the-metrics-alarm-outlives-a-container-that-stops-answering"></a>
### REQ-SESSION-020: Runtime observation is bounded and projected once

**Intent:** Metrics monitoring survives failed peers while normal projection uses one bounded host observation and one conditional D1 mutation.

**Applies To:** System (session lifecycle)

**Acceptance Criteria:**

1. A normal metrics tick uses one bounded authenticated host sample containing classified input, CPU, memory, disk, sync and editor readiness. <!-- @test: src/__tests__/container-metrics.test.ts (REQ-SESSION-020 AC1-2: one complete authenticated observation projects without a D1 pre-read or readback) --> <!-- @impl: src/container/container-metrics.ts::collectMetrics --> <!-- @test: src/__tests__/container-metrics.test.ts (authenticates the private runtime observation probe) -->
2. After local policy decisions, a normal tick performs one conditional lifecycle D1 projection update and no D1 pre-read or readback for lifecycle projection. <!-- @test: src/__tests__/container-metrics.test.ts (REQ-SESSION-020 AC1-2: one complete authenticated observation projects without a D1 pre-read or readback) --> <!-- @impl: src/container/container-metrics.ts::collectMetrics --> <!-- @test: src/__tests__/container-metrics.test.ts (projects one lifecycle observation when no separate clone inventory is reported) -->
3. Host and peer operations use bounded calls except the trusted-session D1 read preceding notification delivery. A stalled read there can delay observation and alarm re-arming. <!-- @impl: src/container/container-metrics.ts::collectMetrics --> <!-- @test: src/__tests__/container-metrics.test.ts (REQ-SESSION-020 AC1-AC2: re-arms the alarm when an in-container poll never answers) --> <!-- @test: src/__tests__/container-metrics.test.ts (REQ-SESSION-020 AC3: bounds peer %s stalls, re-arms and permits a later tick) -->
4. Metrics and activity projection reject array/non-object snapshots and non-boolean `editorReady` or `editorReadyError`. Valid booleans and omitted values remain supported. Transport response and confirmed process exit are separate evidence. <!-- @impl: src/container/container-metrics.ts::collectMetrics --> <!-- @test: src/__tests__/container-metrics.test.ts (REQ-SESSION-020 AC4: rejects $field=$label without publishing readiness, metrics or activity) --> <!-- @test: src/__tests__/container-metrics.test.ts (REQ-SESSION-020 AC4: projects valid readiness ($label) without coercing booleans) --> <!-- @impl: src/container/container-metrics.ts::reconcileContainerTransport --> <!-- @test: src/__tests__/container-metrics.test.ts (does not flip a live session to stopped on a single transient not-running tick) --> <!-- @test: src/__tests__/container-metrics.test.ts (REQ-SESSION-020 AC4: rejects a $label array snapshot without projecting its contents) -->
5. D1 projection failure cannot authorize reconstruction, termination, `unreachable`, or `stopped`. <!-- @impl: src/container/container-metrics.ts::collectMetrics --> <!-- @test: src/__tests__/container-metrics.test.ts (continues without transport recovery when the lifecycle projection fails) --> <!-- @test: src/__tests__/lib/session-d1-lifecycle.test.ts (a healthy host with a failed D1 projection or local timing read never opens a transport incident) -->
6. Tracked clone inventory, trusted identity, agent events, Timekeeper accounting and Durable Object storage are separately owned and excluded from the one-sample/one-update projection budget. <!-- @impl: src/container/container-metrics.ts::collectMetrics --> <!-- @test: src/__tests__/container-metrics.test.ts (D3/D4: delivered notifications preserve parsed activity and cannot extend the idle deadline) --> <!-- @test: host/__tests__/request-router.test.js (REQ-SESSION-020: deferred inventory negotiation keeps health and inventory separately authenticated) --> <!-- @test: src/__tests__/lib/session-d1-lifecycle.test.ts (REQ-GITHUB-015 AC6: %s host inventory cannot erase a clone committed while the scan is in flight) -->

**Constraints:**

- Existing idle-input policy, [usage authority](subscription.md#req-sub-006-real-time-usage-tracking-via-timekeeper-do) and final-sync deadlines remain unchanged.
- Only the first host response supplies the metrics sample. Eligible clone inventory may use a separate bounded request under [REQ-GITHUB-015](github.md#req-github-015-workspace-repository-tracking); legacy hosts may bundle metrics in that response, which are ignored. <!-- @impl: host/src/request-router.ts::createRequestHandler -->
- A known unreachable incident takes priority over an inventory scan and ordinary metrics projection. <!-- @test: src/__tests__/lib/session-d1-lifecycle.test.ts (REQ-SESSION-022 AC4: a timely host response recovers before optional %s work) --> <!-- @impl: src/container/container-metrics.ts::collectMetrics -->

**Priority:** P0

**Dependencies:** [REQ-SESSION-018](#req-session-018-d1-lifecycle-evidence-is-generation-fenced)

**Verification:** Automated: [container-metrics.test.ts](../../src/__tests__/container-metrics.test.ts), [session-d1-lifecycle.test.ts](../../src/__tests__/lib/session-d1-lifecycle.test.ts), [request-router.test.js](../../host/__tests__/request-router.test.js)

**Status:** Implemented

---

<a id="req-session-021-unreachable-container-transport-initiates-coordinator-reconstruction"></a>
### REQ-SESSION-021: Complete transport failure opens one unreachable incident

**Intent:** Host transport uncertainty becomes recoverable shared state without stopping or replacing the workload.

**Applies To:** User

**Acceptance Criteria:**

1. A complete bounded host-transport failure conditionally opens one incident for the current generation and persists `unreachable`, incident identity, first-observed time and an absolute deadline 120 seconds later. <!-- @impl: src/lib/session-repository.ts::observeUnreachable --> <!-- @impl: src/lib/session-repository.ts::observedAtMs + 120_000 = 120_000 --> <!-- @test: src/__tests__/lib/session-d1-lifecycle.test.ts (persists the first complete failure, joins replay/reconstruction without extending its 120s deadline) -->
2. Opening an incident occurs before Durable Object reset or reconstruction and leaves the container and PTY untouched. <!-- @impl: src/container/container-metrics.ts::collectMetrics --> <!-- @test: src/__tests__/lib/session-d1-lifecycle.test.ts (D1 remains authoritative across both bounded reconstructions and exhaustion, without restarting the incident) -->
3. Repeated failures join the existing incident and never move its first-observed time or deadline. <!-- @impl: src/lib/session-repository.ts::observeUnreachable --> <!-- @test: src/__tests__/lib/session-d1-lifecycle.test.ts (persists the first complete failure, joins replay/reconstruction without extending its 120s deadline) -->
4. D1 failure is treated as persistence uncertainty and never opens a transport incident. <!-- @impl: src/container/container-metrics.ts::collectMetrics --> <!-- @test: src/__tests__/lib/session-d1-lifecycle.test.ts (D1 outage or ambiguous failed projection cannot authorize reconstruction, SIGTERM or force) -->
5. `unreachable` retains workload ownership. That ownership counts toward capacity under [REQ-SESSION-007](#req-session-007-workload-owning-session-count-is-limited-per-tier) and blocks destructive reconciliation under [REQ-STOR-259](storage.md#req-stor-259-managed-reconciliation-admission). <!-- @impl: src/lib/session-authority.ts::countWorkloadOwningSessions --> <!-- @impl: src/lib/session-helpers.ts::hasOwningSessionContainer --> <!-- @test: src/__tests__/lib/session-d1-lifecycle.test.ts (an unreachable workload retains capacity and managed reconciliation ownership) -->
6. Accelerated recovery work remains non-billable and does not create another quota or usage source. <!-- @impl: src/container/container-metrics.ts::collectMetrics --> <!-- @test: src/__tests__/lib/session-d1-lifecycle.test.ts (all failure, reconstruction, recovery and stopping ticks skip actual Timekeeper I/O and quota-stop drains) -->

**Constraints:** The deadline is earliest termination eligibility, not guaranteed exit time.

**Priority:** P0

**Dependencies:** [REQ-SESSION-018](#req-session-018-d1-lifecycle-evidence-is-generation-fenced), [REQ-SESSION-020](#req-session-020-runtime-observation-is-bounded-and-projected-once)

**Verification:** Automated: [session-d1-lifecycle.test.ts](../../src/__tests__/lib/session-d1-lifecycle.test.ts)

**Status:** Implemented

---

<a id="req-session-022-transport-recovery-is-confirmed-and-bounded"></a>
### REQ-SESSION-022: Unreachable recovery preserves process identity

**Intent:** Coordinator reconstruction reattaches to the existing process and confirms recovery only from current-generation host evidence.

**Applies To:** User

**Acceptance Criteria:**

1. A reconstructed Durable Object performs one bounded primary-consistent D1 recovery read and adopts only its previously assigned generation, incident and absolute deadline. <!-- @impl: src/container/container-metrics.ts::collectMetrics --> <!-- @test: src/__tests__/lib/session-d1-lifecycle.test.ts (D1 remains authoritative across both bounded reconstructions and exhaustion, without restarting the incident) -->
2. Reconstruction probes the existing container through retained SDK/process identity and never invokes Start or allocates another generation. <!-- @impl: src/container/container-metrics.ts::collectMetrics --> <!-- @test: src/__tests__/lib/session-d1-lifecycle.test.ts (SDK false uses an authenticated no-start probe; HTTP and malformed JSON are reachability, not incidents) -->
3. A qualifying host response proves transport reachability even if it does not provide a valid projection snapshot under [REQ-SESSION-020](#req-session-020-runtime-observation-is-bounded-and-projected-once). <!-- @impl: src/container/container-metrics.ts::collectMetrics --> <!-- @test: src/__tests__/lib/session-d1-lifecycle.test.ts (a healthy host with a failed D1 projection or local timing read never opens a transport incident) -->
4. A host response received before expiry can clear the same incident and return the session to `running` without replacing the container or PTY. <!-- @impl: src/lib/session-repository.ts::recoverUnreachable --> <!-- @test: src/__tests__/lib/session-d1-lifecycle.test.ts (recovers on any same-incident host response before deadline without an ordinary projection bypass) --> <!-- @impl: src/container/container-metrics.ts::collectMetrics --> <!-- @test: src/__tests__/lib/session-d1-lifecycle.test.ts (REQ-SESSION-022 AC4: a timely host response recovers before optional %s work) --> <!-- @test: src/__tests__/lib/session-d1-lifecycle.test.ts (REQ-SESSION-022 AC4: a host response at expiry cannot recover the incident) --> <!-- @test: src/__tests__/lib/session-d1-lifecycle.test.ts (REQ-SESSION-022 AC4: a failed ordinary projection does not discard a timely recovery response) -->
5. Reconstruction failure or another transport failure retains the same incident and deadline. <!-- @impl: src/lib/session-repository.ts::observeUnreachable --> <!-- @test: src/__tests__/lib/session-d1-lifecycle.test.ts (D1 remains authoritative across both bounded reconstructions and exhaustion, without restarting the incident) -->
6. Old callbacks, alarms and reconstruction work cannot adopt a newer generation. <!-- @impl: src/container/container-metrics.ts::captureMetricsExecution --> <!-- @test: src/__tests__/lib/session-d1-lifecycle.test.ts (a late failed observation and old alarm cannot affect a replacement generation) -->

**Constraints:** Existing reconstruction and PTY reattachment behavior is preserved. Recovery eligibility uses coordinator receipt time, not the host timestamp, body parsing, or D1 completion. Responses at expiry do not qualify. <!-- @impl: src/container/container-metrics.ts::collectMetrics -->

**Priority:** P0

**Dependencies:** [REQ-SESSION-021](#req-session-021-complete-transport-failure-opens-one-unreachable-incident)

**Verification:** Automated: [session-d1-lifecycle.test.ts](../../src/__tests__/lib/session-d1-lifecycle.test.ts)

**Status:** Implemented

---

<a id="req-session-023-accelerated-recovery-preserves-usage-and-quota"></a>
### REQ-SESSION-023: Recovery and persistence uncertainty do not bill usage

**Intent:** Recovery probes and D1 reconciliation do not alter the user's usage or quota.

**Applies To:** User

**Acceptance Criteria:**

1. Accelerated transport-recovery probes add no billable usage and submit no ordinary usage reports. <!-- @impl: src/container/container-metrics.ts::collectMetrics --> <!-- @test: src/__tests__/lib/session-d1-lifecycle.test.ts (all failure, reconstruction, recovery and stopping ticks skip actual Timekeeper I/O and quota-stop drains) -->
2. D1 persistence-reconciliation work adds no billable usage and does not change quota. <!-- @impl: src/container/container-metrics.ts::collectMetrics --> <!-- @test: src/__tests__/lib/session-d1-lifecycle.test.ts (a hung %s is bounded and nonbillable; late SQL cannot overwrite a newer %s) -->
3. Unreachable time and stopping retries do not create a second accounting source. <!-- @impl: src/container/container-metrics.ts::collectMetrics --> <!-- @test: src/__tests__/lib/session-d1-lifecycle.test.ts (all failure, reconstruction, recovery and stopping ticks skip actual Timekeeper I/O and quota-stop drains) -->
4. Ordinary classified-input idle policy and Timekeeper authority remain unchanged. <!-- @impl: src/container/container-metrics.ts::collectMetrics --> <!-- @test: src/__tests__/lib/session-d1-lifecycle.test.ts (an exhausted incident recovers without billing, then ordinary healthy usage and the single projection resume) -->

**Constraints:** Accounting remains owned by the existing usage subsystem.

**Priority:** P0

**Dependencies:** [REQ-SESSION-021](#req-session-021-complete-transport-failure-opens-one-unreachable-incident)

**Verification:** Automated: [session-d1-lifecycle.test.ts](../../src/__tests__/lib/session-d1-lifecycle.test.ts)

**Status:** Implemented

---

<a id="req-session-024-transport-recovery-evidence-is-durable-and-observable"></a>

<a id="req-session-024-transport-recovery-ownership-is-durable"></a>
### REQ-SESSION-024: Recovery deadline and termination intent are durable

**Intent:** Recovery ownership survives coordinator replacement, and deadline expiry cannot target a replacement process.

**Applies To:** System (session lifecycle)

**Acceptance Criteria:**

1. D1 retains incident identity, first-observed time, absolute deadline, lifecycle generation and termination intent until recovery or confirmed exit resolves them. <!-- @impl: src/lib/session-repository.ts::observeUnreachable --> <!-- @test: src/__tests__/lib/session-d1-lifecycle.test.ts (persists the first complete failure, joins replay/reconstruction without extending its 120s deadline) -->
2. At expiry, the current owner conditionally claims `stopping` for the same generation and incident at the first available execution. An unresolved recovery write after a timely response defers the claim for that tick without extending the deadline. <!-- @impl: src/lib/session-repository.ts::claimUnreachableTermination --> <!-- @impl: src/container/container-metrics.ts::collectMetrics --> <!-- @test: src/__tests__/lib/session-d1-lifecycle.test.ts (claims only the exact expired incident, blocks Start, and never treats signal acceptance as exit) --> <!-- @test: src/__tests__/lib/session-d1-lifecycle.test.ts (REQ-SESSION-024 AC2: expiry distinguishes %s recovery writes) -->
3. Outstanding termination intent blocks Start until confirmed exit or a reviewed reconciliation resolves it. <!-- @impl: src/lib/session-repository.ts::start --> <!-- @test: src/__tests__/lib/session-d1-lifecycle.test.ts (claims only the exact expired incident, blocks Start, and never treats signal acceptance as exit) -->
4. Immediately before signalling, execution rechecks generation ownership and cannot signal a replacement generation. <!-- @impl: src/container/container-lifecycle.ts::terminateUnreachable --> <!-- @test: src/__tests__/lib/session-d1-lifecycle.test.ts (a teardown epoch change during D1 authorization prevents a stale native %s) -->
5. Recovery sends low-level SIGTERM even when the SDK `running` flag is transiently false. <!-- @impl: src/container/container-lifecycle.ts::terminateUnreachable --> <!-- @test: src/__tests__/lib/session-d1-lifecycle.test.ts (first failed probe is nonbillable, survives reconstruction, signals at 120s even with SDK false, destroys only after 135s grace) -->
6. Unconfirmed recovery termination escalates to one durably claimed, same-generation native destruction attempt after the existing 135-second shutdown budget. <!-- @impl: src/container/container-lifecycle.ts::terminateUnreachable --> <!-- @impl: src/container/container-lifecycle.ts::hardKillMs = 135_000 --> <!-- @impl: src/lib/session-repository.ts::markRecoveryForceStarted --> <!-- @test: src/__tests__/lib/session-d1-lifecycle.test.ts (first failed probe is nonbillable, survives reconstruction, signals at 120s even with SDK false, destroys only after 135s grace) --> <!-- @test: src/__tests__/lib/session-d1-lifecycle.test.ts (the automatic force CAS consumes only the exact intent with no pending boundary and preserves its grace origin) -->
7. Signal acceptance and failed or unconfirmed destruction retain actionable `stopping` ownership; only generation-fenced positive process exit or awaited destruction confirming exit transitions to `stopped`. <!-- @impl: src/lib/session-repository.ts::confirmStopped --> <!-- @impl: src/container/container-lifecycle.ts::terminateUnreachable --> <!-- @test: src/__tests__/lib/session-d1-lifecycle.test.ts (a failed force is durable across reconstruction; only manual %s retries native destruction) --> <!-- @test: src/__tests__/lib/session-d1-lifecycle.test.ts (a never-settling provider is bounded with no automatic alarm, yet late completion confirms the current generation) -->

**Constraints:**

- Exactly-once external signalling is not promised.
- Established final-event, final-sync and teardown deadlines are unchanged.

**Priority:** P0

**Dependencies:** [REQ-SESSION-022](#req-session-022-unreachable-recovery-preserves-process-identity)

**Verification:** Automated: [session-d1-lifecycle.test.ts](../../src/__tests__/lib/session-d1-lifecycle.test.ts)

**Status:** Implemented

---

<a id="req-session-025-transport-recovery-failures-are-observable"></a>
### REQ-SESSION-025: Lifecycle recovery is observably correlated

**Intent:** Operators receive bounded, privacy-safe evidence for lifecycle transitions without high-volume normal-path logging.

**Applies To:** Operator

**Acceptance Criteria:**

1. Structured recovery events identify generation and available incident for opening, reconstruction, recovery and recovery-expiry termination/signalling. Context-bearing final-sync and exit observations retain their known lifecycle identity; unavailable identity remains explicit. <!-- @impl: src/container/container-metrics.ts::collectMetrics --> <!-- @impl: src/container/container-lifecycle.ts::terminateUnreachable --> <!-- @test: src/__tests__/container/index.test.ts (REQ-SESSION-025 AC1-2: user Stop retains final-sync context and confirms only after native completion) -->
2. Distinguish user, idle, quota, recovery-expiry, host-transport, D1-outage and platform/unknown evidence. <!-- @impl: src/container/container-metrics.ts::collectMetrics --> <!-- @impl: src/container/session-shutdown-queue.ts::acceptShutdown --> <!-- @impl: src/container/container-lifecycle.ts::stopSession --> <!-- @impl: src/container/container-lifecycle.ts::terminateUnreachable --> <!-- @impl: src/container/container-lifecycle.ts::confirmMonitoredExit --> <!-- @test: src/__tests__/container/index.test.ts (REQ-SESSION-025 AC1-2: $completion exit preserves observed incident without inventing an initiator) --> <!-- @test: src/__tests__/container-metrics.test.ts (AC2: quota shutdown is distinct from idle and still drains before stopping) --> <!-- @test: src/__tests__/lib/session-d1-lifecycle.test.ts (D1 outage or ambiguous failed projection cannot authorize reconstruction, SIGTERM or force) --> <!-- @test: src/__tests__/lib/session-d1-lifecycle.test.ts (first failed probe is nonbillable, survives reconstruction, signals at 120s even with SDK false, destroys only after 135s grace) --> <!-- @test: src/__tests__/routes/session-shutdown.test.ts (REQ-SESSION-043: %s Stop shares one save, consolidation and exit with the other trigger) --> <!-- @impl: src/container/container-lifecycle.ts::onError --> <!-- @test: src/__tests__/container-metrics.test.ts (AC1/4: an SDK error retains actionable context without exporting private payloads or changing retry timing) -->
3. Healthy metrics ticks and unchanged healthy state are not logged per occurrence. A failed or timed-out R2 sync emits a warning on each metrics tick while unhealthy. <!-- @test: src/__tests__/container-metrics.test.ts (REQ-SESSION-025 AC3: repeated %s sync ticks each emit a warning and healthy recovery stops warnings) --> <!-- @impl: src/container/container-metrics.ts::collectMetrics --> <!-- @test: src/__tests__/container-metrics.test.ts (AC3: repeated healthy observations retain runtime state without repeating ordinary log output) -->
4. Logs contain no credentials, tokens, transcript or terminal content, or per-file paths. <!-- @impl: src/routes/container/lifecycle.ts::runStartStage --> <!-- @impl: src/routes/session/crud.ts::app --> <!-- @test: src/__tests__/container/index.test.ts (REQ-SESSION-025 AC4: teardown %s retains safe diagnostics and best-effort/exit authority) --> <!-- @test: src/__tests__/index.test.ts (REQ-SESSION-025: final Worker lifecycle error logging) -->
5. D1 row and statement metadata is sampled or aggregated during integration rather than emitted as another high-volume stream. <!-- @manual: Integration D1 metadata sampling -->
6. The entrypoint logs shutdown elapsed time for watchdog tuning. <!-- @impl: entrypoint.sh::shutdown_handler --> <!-- @manual -->
7. The container's stop handler logs total elapsed shutdown time. <!-- @impl: src/container/container-lifecycle.ts::onStop --> <!-- @impl: src/container/index.ts::onStop --> <!-- @test: src/__tests__/container/index.test.ts (onStop logs shutdownElapsedMs reflecting real elapsed time between destroy and onStop) -->

**Notes:** Recovery observations use available identities and bounded categories, not a universal event enum or reconstructed initiator. [Integration aggregation](../../documentation/lanes/container.md#integration-d1-metadata-sampling) uses existing platform analytics rather than an application telemetry stream.

**Constraints:**

- Use the existing structured logger; no new telemetry framework.
- Do not infer an initiator from unrelated evidence.

**Priority:** P0

**Dependencies:** [REQ-SESSION-024](#req-session-024-recovery-deadline-and-termination-intent-are-durable)

**Verification:** Automated: [container-metrics.test.ts](../../src/__tests__/container-metrics.test.ts), [session-d1-lifecycle.test.ts](../../src/__tests__/lib/session-d1-lifecycle.test.ts), [container/index.test.ts](../../src/__tests__/container/index.test.ts), [index.test.ts](../../src/__tests__/index.test.ts), [lifecycle.test.ts](../../src/__tests__/routes/container/lifecycle.test.ts), [session.test.ts](../../src/__tests__/routes/session.test.ts), [Queued Stop log reasons](../../src/__tests__/routes/session-shutdown.test.ts); Manual: [Integration D1 metadata sampling](../../documentation/lanes/container.md#integration-d1-metadata-sampling), [Shutdown elapsed observation](../../documentation/lanes/vault.md#req-vault-006-manual-qualification)

**Status:** Implemented

---

### REQ-SESSION-247: Monitor-confirmed exit attribution

**Intent:** Operators can distinguish the observation that confirms exit from a Stop request that was already accepted.

**Applies To:** Operator

**Acceptance Criteria:**

1. A monitor-confirmed exit retains the observed reason when confirmation is retried. <!-- @impl: src/container/index.ts::container --> <!-- @test: src/__tests__/routes/session-shutdown.test.ts (REQ-SESSION-025 AC2: a rollout monitor exit retains its reason when D1 confirmation is retried) -->
2. A monitor-confirmed exit reports the trigger of an accepted queued Stop with matching generation and termination intent separately from the observed exit reason. <!-- @impl: src/container/container-lifecycle.ts::confirmMonitoredExit --> <!-- @test: src/__tests__/routes/session-shutdown.test.ts (REQ-SESSION-025 AC2: monitor exit after the Stop intent is claimed preserves its trigger before teardown) --> <!-- @test: src/__tests__/routes/session-shutdown.test.ts (REQ-SESSION-025 AC2: monitor exit before SIGTERM records %s Stop separately from the exit reason) --> <!-- @test: src/__tests__/container/index.test.ts (REQ-SESSION-247 AC2: monitor exit preserves its reason without attributing a mismatched queued Stop) -->

**Constraints:** The matching trigger is diagnostic, not exit-cause evidence or teardown authority.

**Priority:** P0

**Dependencies:** [REQ-SESSION-025](#req-session-025-lifecycle-recovery-is-observably-correlated)

**Verification:** Automated: [session-shutdown.test.ts](../../src/__tests__/routes/session-shutdown.test.ts), [container/index.test.ts](../../src/__tests__/container/index.test.ts)

**Status:** Implemented

---

<a id="req-session-026-transport-recovery-scheduling-failures-reach-lifecycle-callers"></a>
### REQ-SESSION-026: Lifecycle scheduling and persistence failures remain actionable

**Intent:** Recovery work never reports success when required scheduling or authoritative persistence did not complete.

**Applies To:** System (session lifecycle)

**Acceptance Criteria:**

1. Failure to schedule required recovery, reconciliation, termination or confirmed-exit work is logged with generation and available incident identity. <!-- @test: src/__tests__/container/session-stop.test.ts (ordinary Stop late native exit confirmation) --> <!-- @test: src/__tests__/lib/session-d1-lifecycle.test.ts (required scheduling failure is observable and does not signal, reset, or release ownership) --> <!-- @impl: src/container/container-metrics.ts::collectMetrics --> <!-- @impl: src/container/container-metrics.ts::scheduleRecoveryOwnershipReadRetry --> <!-- @impl: src/container/container-lifecycle.ts::onStop --> <!-- @impl: src/container/container-lifecycle.ts::onError --> <!-- @test: src/__tests__/container-metrics.test.ts (propagates a required ownership-read retry alarm failure without billing or destructive effects) --> <!-- @test: src/__tests__/container-metrics.test.ts (REQ-SESSION-026 AC1: required alarm failure retains the observed D1 incident identity) --> <!-- @test: src/__tests__/container-metrics.test.ts (REQ-SESSION-026 AC1: %s callback alarm failures retain captured context and ownership) --> <!-- @test: src/__tests__/container-metrics.test.ts (REQ-SESSION-026 AC1: %s stop propagates its required alarm failure, not an ancillary failure) -->
2. Failed authoritative mutations retain retryable ownership and cannot be converted into `stopped` or successful recovery. <!-- @test: src/__tests__/container/session-stop.test.ts (ordinary Stop late native exit confirmation) --> <!-- @impl: src/container/container-lifecycle.ts::terminateUnreachable --> <!-- @impl: src/lib/session-repository.ts::recoverUnreachable --> <!-- @impl: src/lib/session-repository.ts::confirmStoppedOrObserved --> <!-- @test: src/__tests__/lib/session-d1-lifecycle.test.ts (D1 outage or ambiguous failed projection cannot authorize reconstruction, SIGTERM or force) --> <!-- @test: src/__tests__/container/session-stop.test.ts (retains stopping when D1 confirmation fails and completes after recovery with a new coordinator) -->
3. Retry work is bounded, duplicate-safe and non-billable. <!-- @impl: src/container/container-metrics.ts::collectMetrics --> <!-- @impl: src/container/container-lifecycle.ts::terminateUnreachable --> <!-- @impl: src/lib/session-repository.ts::markRecoveryForceStarted --> <!-- @test: src/__tests__/lib/session-d1-lifecycle.test.ts (first failed probe is nonbillable, survives reconstruction, signals at 120s even with SDK false, destroys only after 135s grace) --> <!-- @test: src/__tests__/lib/session-d1-lifecycle.test.ts (a failed force is durable across reconstruction; only manual %s retries native destruction) -->
4. If lifecycle authority cannot be established, Start, Stop, Delete, migration and destructive reconciliation fail closed. <!-- @impl: src/routes/container/lifecycle.ts::startOrRestartContainer --> <!-- @impl: src/container/container-lifecycle.ts::stopSession --> <!-- @impl: src/routes/session/crud.ts::app --> <!-- @impl: src/lib/migration-containers.ts::hasHealthyContainer --> <!-- @impl: src/lib/session-helpers.ts::hasOwningSessionContainer --> <!-- @test: src/__tests__/container/session-stop.test.ts (does not claim or destroy on a D1 outage before the claim and permits retry after recovery) --> <!-- @test: src/__tests__/lib/session-authority-outcomes.test.ts (AC5: unavailable D1 rejects admission without changing durable authority) -->
5. After existing bounded retry handling, terminal failure scheduling required recovery, reconciliation, termination or confirmed-exit work propagates to its lifecycle caller. <!-- @impl: src/container/container-metrics.ts::scheduleRecoveryOwnershipReadRetry --> <!-- @impl: src/container/container-lifecycle.ts::onStop --> <!-- @impl: src/container/container-lifecycle.ts::onError --> <!-- @test: src/__tests__/container-metrics.test.ts (REQ-SESSION-026 AC1: required alarm failure retains the observed D1 incident identity) --> <!-- @test: src/__tests__/container-metrics.test.ts (REQ-SESSION-026 AC1: %s callback alarm failures retain captured context and ownership) --> <!-- @test: src/__tests__/container-metrics.test.ts (REQ-SESSION-026 AC1: %s stop propagates its required alarm failure, not an ancillary failure) -->

**Constraints:** A D1 failure and a host-transport failure remain distinct conditions.

**Priority:** P0

**Dependencies:** [REQ-SESSION-024](#req-session-024-recovery-deadline-and-termination-intent-are-durable)

**Verification:** Automated: [container-metrics.test.ts](../../src/__tests__/container-metrics.test.ts), [index.test.ts](../../src/__tests__/container/index.test.ts), [session-d1-lifecycle.test.ts](../../src/__tests__/lib/session-d1-lifecycle.test.ts), [session-stop.test.ts](../../src/__tests__/container/session-stop.test.ts)

**Status:** Implemented

---

### REQ-SESSION-031: D1 session schema stores complete ordered authority

**Intent:** One minimal owner-indexed D1 table stores complete non-secret session records and the fields needed for fenced lifecycle projection.

**Applies To:** System (session lifecycle)

**Acceptance Criteria:**

1. The session table has primary key `(owner_key, session_id)` and complete API fields for name, creation/access timestamps, agent, workspace, terminal mode, tab configuration and clone intent. <!-- @test: src/__tests__/lib/session-authority-outcomes.test.ts (REQ-SESSION-001 AC3 / REQ-SESSION-031 AC1: valid agent and six configured tabs retain complete nonsecret creation data) --> <!-- @impl: migrations/usage/0002_runtime_sessions.sql::CREATE TABLE runtime_sessions -->
2. Lifecycle columns store state, generation, revision, last accepted observation sequence, transition timestamps, reason, readiness and readiness error under database checks. <!-- @test: src/__tests__/lib/session-d1-lifecycle.test.ts (AC2/4: database rejects invalid authority update %s without changing the row) --> <!-- @impl: migrations/usage/0002_runtime_sessions.sql::CREATE TABLE runtime_sessions -->
3. Projection columns store last classified input plus latest CPU, memory, disk, sync and observation time without retaining metric history. <!-- @test: src/__tests__/lib/session-authority-outcomes.test.ts (REQ-SESSION-018 AC3/5: stale generation and non-increasing sequence leave the durable projection unchanged) --> <!-- @impl: migrations/usage/0002_runtime_sessions.sql::CREATE TABLE runtime_sessions -->
4. Incident columns store incident identity, first-observed time and absolute deadline; termination columns store intent identity, generation, claim and signal timestamps. <!-- @test: src/__tests__/lib/session-d1-lifecycle.test.ts (AC2/4: database rejects invalid authority update %s without changing the row) --> <!-- @impl: migrations/usage/0002_runtime_sessions.sql::CREATE TABLE runtime_sessions -->
5. Secondary indexes support batch ordering and the partial shutdown queue, both led by `owner_key`; frequently updated lifecycle or metric fields are not indexed. <!-- @impl: migrations/usage/0005_session_shutdown.sql::CREATE INDEX runtime_sessions_shutdown_order --> <!-- @impl: migrations/usage/0002_runtime_sessions.sql::CREATE INDEX runtime_sessions_owner_activity --> <!-- @test: src/__tests__/lib/session-d1-lifecycle.test.ts (migration creates one owner-led projection index) -->
6. A singleton cutover table records `pending` or `complete`, and Create/Start require `complete`; its migration default is `pending`. <!-- @test: src/__tests__/lib/session-d1-lifecycle.test.ts (AC6: database rejects a second cutover identity or unsupported cutover state) --> <!-- @impl: migrations/usage/0002_runtime_sessions.sql::CREATE TABLE session_cutover --> <!-- @impl: src/lib/session-repository.ts::create --> <!-- @impl: src/lib/session-repository.ts::start -->
7. The additive migration is idempotently managed by the existing usage-database migration path and does not alter analytics tables. <!-- @impl: migrations/usage/0002_runtime_sessions.sql::CREATE TABLE runtime_sessions --> <!-- @impl: scripts/ci/prepare-usage-d1.mjs::prepareUsageD1 --> <!-- @test: src/__tests__/ci/usage-d1-deploy.test.ts (creates one absent database with supported Wrangler arguments, resolves its ID, then applies migrations) --> <!-- @manual: D1 additive migration review -->

**Constraints:**

- Times are UTC ISO-8601 text except explicit millisecond deadlines where arithmetic is required.
- JSON configuration columns are validated at the typed repository boundary.
- Secrets are excluded.

**Priority:** P0

**Dependencies:** [REQ-SESSION-018](#req-session-018-d1-lifecycle-evidence-is-generation-fenced), [REQ-SESSION-030](#req-session-030-one-time-clean-slate-cutover-is-guarded-and-exact)

**Verification:** Automated: [session-authority-outcomes.test.ts](../../src/__tests__/lib/session-authority-outcomes.test.ts), [session-d1-lifecycle.test.ts](../../src/__tests__/lib/session-d1-lifecycle.test.ts), [session-cutover.test.ts](../../src/__tests__/lib/session-cutover.test.ts), [usage database provisioning and migration](../../src/__tests__/ci/usage-d1-deploy.test.ts); Manual: [D1 additive migration review](../../documentation/lanes/billing.md#d1-additive-migration-review)

**Status:** Implemented

---

### REQ-OPS-048: Cleanup-safe service and Browser IDE state

**Intent:** Clearing disposable temporary files must not break service lifecycle or Browser IDE continuity.

**Applies To:** Operator

**Acceptance Criteria:**

1. Shutdown reads service PID files from protected runtime storage. <!-- @impl: entrypoint.sh::shutdown_handler --> <!-- @test: host/__tests__/entrypoint-shutdown.test.js (REQ-OPS-010 AC3 / REQ-OPS-048 AC1: trap handler kills services through protected runtime PID files) -->
2. Host health reports live readiness independently of disposable files. <!-- @impl: host/src/request-router.ts::createRequestHandler --> <!-- @test: host/__tests__/request-router.test.js (REQ-OPS-048 AC2 / REQ-SEC-022: authenticated health retains inventory and live readiness) -->
3. Browser IDE restart requests use the protected trigger file. <!-- @impl: host/src/vscode-proxy.ts::requestOpenvscodeStart --> <!-- @test: host/__tests__/openvscode-proxy.test.js (REQ-OPS-048 AC3: writes the protected restart trigger on first call) -->
4. Browser IDE data and extension roots remain in protected runtime storage. <!-- @impl: entrypoint.sh::_openvscode_launch_once --> <!-- @test: host/__tests__/entrypoint-openvscode.test.js (REQ-IDE-039 AC1 / REQ-OPS-048 AC4: code-server uses protected data and extension roots) -->
5. Extension state capture remains operational through its protected session paths. <!-- @impl: openvscode/agent-sidebar/src/extension-persistence.ts::activateExtensionPersistence --> <!-- @test: openvscode/agent-sidebar/test/extension-persistence.test.ts (REQ-IDE-016 AC4 + REQ-IDE-036 AC4+AC5+AC6 + REQ-IDE-038 AC5 + REQ-OPS-048 AC5: capture preserves state) -->

**Notes:** Browser IDE runtime-path and capture evidence is documented in [Browser IDE runtime paths](../../documentation/lanes/container.md#code-server-browser-ide).

**Constraints:** Raw service and Browser IDE runtime roots are container-scoped and not synced to R2. Only the approved captured state can persist through the Browser IDE storage contract.

**Priority:** P0

**Dependencies:** [REQ-OPS-010](operations.md#req-ops-010-graceful-container-shutdown-preserves-data), [REQ-IDE-003](browser-ide.md#req-ide-003-ide-lifecycle-and-availability)

**Verification:** Automated: [entrypoint-shutdown.test.js](../../host/__tests__/entrypoint-shutdown.test.js), [request-router.test.js](../../host/__tests__/request-router.test.js), [openvscode-proxy.test.js](../../host/__tests__/openvscode-proxy.test.js), [entrypoint-openvscode.test.js](../../host/__tests__/entrypoint-openvscode.test.js), [extension-persistence.test.ts](../../openvscode/agent-sidebar/test/extension-persistence.test.ts)

**Status:** Implemented

---
