# API Reference

Public Worker, authenticated proxy, and integration endpoint contracts for Codeflare. Private host-only routes are identified but owned by the runtime lanes.

**Audience:** Developers

**Owns:** method, public path, authorization, request, response, error, rate-limit, requirement, and handler contracts. **Does not own:** provisioning implementation, private host mechanics, deployment values, security rationale, or operator policy/procedure. Conductor's [requirements](https://github.com/nikolanovoselec/codeflare-operator-conductor/blob/develop/sdd/spec/conductor.md) own packet/lane/reviewer behavior, history/reassessment and publication format. Existing `review-*` handler names identify actual Root adapters, not ownership of that application policy.

## Contents

- [Conventions](#conventions)
- [Session Management](#session-management)
- [Container Lifecycle](#container-lifecycle)
- [Pi Chat handoff](#pi-chat-handoff)
- [Operator Activities](#operator-activities)
- [Internal Review enrollment](#internal-review-enrollment)
- [Private Hermes shutdown Host API](#private-hermes-shutdown-host-api)
- [Internal Operator Host APIs](#internal-operator-host-apis)
- [Terminal](#terminal)
- [Vault](#vault)
- [Browser IDE](#browser-ide)
- [User Management](#user-management)
- [Notifications](#notifications)
- [Auth (SaaS Mode)](#auth-saas-mode)
- [Usage](#usage)
- [Admin](#admin)
- [Billing](#billing)
- [Deploy Keys](#deploy-keys)
- [GitHub Integration](#github-integration)
- [Cloudflare Integration](#cloudflare-integration)
- [Public (Unauthenticated)](#public-unauthenticated)
- [Discoverability Documents](#discoverability-documents)
- [Setup](#setup)
- [Storage (R2 File Browser)](#storage-r2-file-browser)
- [Preferences](#preferences)
- [Public (Onboarding)](#public-onboarding)
- [Public (Landing)](#public-landing)
- [Health](#health)
- [Requirement and Source Map](#requirement-and-source-map)
- [Related Documentation](#related-documentation)

---

<a id="conventions"></a>
## Contract Conventions

### Route Ownership

| Surface | Owner and exposure |
|---|---|
| Worker `/api/*` and `/public/*` | Public edge API. Each table below states whether the route is unauthenticated, cookie-authenticated, or service-authenticated. |
| Worker `/api/container/*` | Authenticated edge proxy into the caller's session container; these are not direct host URLs. |
| Host `/health`, `/activity`, `/internal/runtime-observation`, `/terminal` | Private container-server routes reached through the Durable Object or Worker proxy. Rich health and consolidated runtime observation include metrics; normal metrics collection uses the authenticated consolidated observation. There is no separate `/metrics` route. Runtime mechanics belong to [Container](container.md). |
| Worker and host `/api/vscode/:sessionId/*` | Authenticated Worker route with private forwarding to the same host path; IDE process and proxy mechanics belong to [Terminal & IDE](terminal-and-ide.md#browser-ide-internals). |
| Worker and host `/api/pi-web/:sessionId/…` | [Same-origin Chat path](#pi-chat-handoff) for the owner's eligible running Classic Pi Terminal workspace; the Host binds stock web requests to the current transcript writer. <!-- @impl: src/routes/pi-web.ts::handlePiWebRequest --> <!-- @impl: host/src/pi-web-proxy.ts::createPiWebProxy --> |

Route paths in this reference are externally callable only where their row says so; a private host path is not an alternate public endpoint.

### Common Response Headers

| Header | Description |
|--------|-------------|
| `X-Request-ID` | Correlation ID: caller value matching `[A-Za-z0-9_-]{1,64}`, otherwise a generated eight-character ID; not guaranteed unique |
| `X-RateLimit-Limit` | Max requests per window (rate-limited endpoints) |
| `X-RateLimit-Remaining` | Requests remaining (rate-limited endpoints) |

### Error Response Format

Typed `AppError` responses use this shared envelope. Route-specific and framework errors can differ; an unexpected generic `500` has no `code`. <!-- @impl: src/index.ts::app -->

```json
{ "error": "User-friendly message", "code": "ERROR_CODE" }
```

Codes: `NOT_FOUND` (404), `VALIDATION_ERROR` (400), `CONTAINER_ERROR` (500), `AUTH_ERROR` (401), `FORBIDDEN` (403), `SETUP_ERROR` (400), `RATE_LIMIT_ERROR` (429), `QUOTA_EXCEEDED` (402), `CIRCUIT_BREAKER_OPEN` (503).

A `SetupError` handled outside the stream uses `{ success: false, steps, error, code }`. A failure after the Setup NDJSON stream starts uses the [stream completion envelope](#ndjson-stream-contract) instead.

## Session Management

`POST /api/sessions` accepts optional request-body `agentType` for the coding-agent choice; validation and defaulting remain server-owned ([REQ-AGENT-002](../../sdd/spec/agents.md#req-agent-002-agent-selection-at-session-creation)).

| Method | Path | Auth | Implements | Description |
|--------|----------|------|------------|-------------|
| GET | `/api/sessions` | Session cookie | [REQ-SESSION-028](../../sdd/spec/session-lifecycle.md#req-session-028-session-authority-has-no-kv-compatibility-path) AC1 | List the authenticated owner’s D1 sessions. A bounded [saved metadata lookup](../../sdd/spec/session-lifecycle.md#req-session-248-session-card-summaries) can refresh `transcriptBytes` without reading transcript bodies or waking containers. |
| POST | `/api/sessions` | Session cookie | [REQ-SESSION-001](../../sdd/spec/session-lifecycle.md#req-session-001-session-creation-with-name-and-agent-type), [REQ-ENTERPRISE-003](../../sdd/spec/agents.md#req-enterprise-003-agent-allowlist-in-enterprise-mode), [REQ-IDE-048](../../sdd/spec/browser-ide.md#req-ide-048-default-workspace-and-dashboard-owned-vs-code-sessions) | Create session record (10 requests/user/minute; snapshots the server-owned entitled default workspace unless [an eligible Pi surface overrides it](#pi-chat-handoff); strict body validation rejects client-supplied `workspace`; does not consume a concurrent-running slot; under enterprise mode `agentType` outside the wizard-governed allowlist is rejected 400) |
| GET | `/api/sessions/:id` | Session cookie | [REQ-SESSION-028](../../sdd/spec/session-lifecycle.md#req-session-028-session-authority-has-no-kv-compatibility-path) AC1 | Read one owner-scoped D1 session. |
| PATCH | `/api/sessions/:id` | Session cookie | [REQ-SESSION-027](../../sdd/spec/session-lifecycle.md#req-session-027-user-can-rename-sessions) | Update session (rename or `tabConfig`); the accepted `name` is sanitized and returned. <!-- @impl: src/routes/session/crud.ts::app.patch --> |
| DELETE | `/api/sessions/:id` | Session cookie | [REQ-SESSION-006](../../sdd/spec/session-lifecycle.md#req-session-006-user-can-stop-restart-and-delete-sessions) AC5–AC6; [REQ-SESSION-009](../../sdd/spec/session-lifecycle.md#req-session-009-container-destroy-wipes-session-state) AC5 | Gracefully stop the captured generation if needed and delete only that confirmed-stopped D1 row. Ambiguity or a newer generation prevents deletion. Eligible Advanced Hermes Delete returns `202` on [queue acceptance](#queued-hermes-shutdown), not deletion. See [recovery Delete](#recovery-delete) for deleting without consolidation. |
| POST | `/api/sessions/:id/touch` | Session cookie | [REQ-SESSION-018](../../sdd/spec/session-lifecycle.md#req-session-018-d1-lifecycle-evidence-is-generation-fenced) AC5 | Update `lastAccessedAt` and advance the response revision without changing lifecycle state. |
| POST | `/api/sessions/:id/workspace-ready?generation=<n>` | Session cookie (owner), same origin | [REQ-MEM-034](../../sdd/spec/memory.md#req-mem-034-cumulative-vault-graph-boot-publication) AC3–4 | Notify the existing Host for the owner’s current unfenced running generation; never starts a container. `204` acknowledges admission, not a completed marker write. The marker gates only [session capture compaction](storage-and-sync.md#session-capture-compaction-req-stor-052). Host retries once while ready; success suppresses repeats. No graph is probed or published. |
| POST | `/api/sessions/:id/stop` | Session cookie | [REQ-SESSION-006](../../sdd/spec/session-lifecycle.md#req-session-006-user-can-stop-restart-and-delete-sessions) AC3/AC6; [REQ-SESSION-035](../../sdd/spec/session-lifecycle.md#req-session-035-stale-stopping-retains-ownership-until-confirmed-exit) AC4–AC5 | The owning DO claims or reuses the captured generation’s termination intent and confirms stopped only after exit evidence. Already stopped is a no-op. Eligible Advanced Hermes Stop returns `202` on [queue acceptance](#queued-hermes-shutdown). |
| POST | `/api/sessions/:id/retry-memory-consolidation` | Session cookie (owner) | [REQ-SESSION-043](../../sdd/spec/session-lifecycle.md#req-session-043-queued-graceful-shutdown-and-memory-recovery) AC4; [REQ-SESSION-046](../../sdd/spec/session-lifecycle.md#req-session-046-memory-recovery-after-an-unexpected-exit) | `202` queues headless Retry for a pinned digest or a confirmed final save. `404` for absent or unowned sessions; `409` for ineligible or unresolved work. Uses the Stop rate limit. See [queued shutdown](#queued-hermes-shutdown). |
| POST | `/api/sessions/:id/kill` | Session cookie (owner) | [REQ-SESSION-039](../../sdd/spec/session-lifecycle.md#req-session-039-authorized-do-owned-native-kill), [REQ-SESSION-040](../../sdd/spec/session-lifecycle.md#req-session-040-kill-confirmation-retry-and-generation-fencing) | Force-destroy independently of graceful Stop (10 requests/user/minute); confirmed exit required, uncertainty retryable. Retains the session row and persisted R2 files. Bypasses final sync; unsynced container-local edits can be lost. Hosted native qualification and owner acceptance remain pending. |
| GET | `/api/sessions/:id/status` | Session cookie | [REQ-SESSION-028](../../sdd/spec/session-lifecycle.md#req-session-028-session-authority-has-no-kv-compatibility-path) AC1, [REQ-SESSION-018](../../sdd/spec/session-lifecycle.md#req-session-018-d1-lifecycle-evidence-is-generation-fenced) AC1 | Return the owner’s stored D1 session and lifecycle status without a live container probe. |
| GET | `/api/sessions/batch-status` | Session cookie | [REQ-SESSION-010](../../sdd/spec/session-lifecycle.md#req-session-010-session-status-observable-from-dashboard) AC1–AC3, [REQ-SESSION-035](../../sdd/spec/session-lifecycle.md#req-session-035-stale-stopping-retains-ownership-until-confirmed-exit) AC1 | Return this owner's lifecycle, readiness, activity, and metrics projection from D1 without changing stale `stopping` ownership; successful projections are `no-store`. |
| GET | `/api/sessions/ancillary-status` | Session cookie | [REQ-AGENT-049](../../sdd/spec/agents.md#req-agent-049-auto-upgrade-preseed-on-release), [REQ-STOR-036](../../sdd/spec/storage.md#req-stor-036-managed-reconciliation-progress-reads), [REQ-ENTERPRISE-315](../../sdd/spec/subscription.md#req-enterprise-315-enterprise-pro-seed-migration) AC1 | Slower usage, storage-cache, entitlement, managed-release, preseed, and governed-migration projection; always `no-store` |
| POST | `/api/sessions/migration/retry` | Session cookie (owner), [shared mutation CSRF](#shared-mutation-csrf) | [REQ-ENTERPRISE-322](../../sdd/spec/storage.md#req-enterprise-322-owner-authorized-migration-retry) | Send `{ haltedAt }` using `bucketMigrationHaltedAt` from ancillary status. `202 { success: true }` queues the same halted scan; writes stay gated until verification. |
| POST | `/api/sessions/sync` | Session cookie | [REQ-STOR-015](../../sdd/spec/storage.md#req-stor-015-explicit-sync-trigger-from-ui) | Trigger bisync across the authenticated user's workload-owning sessions (`starting`, `running`, `unreachable`, `stopping`), returning `{sessions, count}` with one trigger result per selected session. During bucket migration, returns `{sessions: [], count: 0}` without sending triggers. |

After an ordinary Stop claim is refused, Delete [rechecks the captured generation](container.md#teardown-orchestration). A missing row or different generation returns `409` with `Session shutdown authority changed`. For the same generation, Delete rechecks Hermes queue eligibility. `202` means queued, not deleted. If no queue response applies, Delete proceeds only for a confirmed-stopped generation; other states return the same conflict. <!-- @impl: src/routes/session/crud.ts::app -->

The final delete returns `200` only if it removes the captured row. If the conditional write matches no row, such as when a new Start wins, Delete returns the same `409` without deleting a replacement. Storage errors still fail the request. See [REQ-SESSION-006 AC5–AC6](../../sdd/spec/session-lifecycle.md#req-session-006-user-can-start-stop-restart-and-delete-sessions). <!-- @impl: src/routes/session/crud.ts::app --> <!-- @impl: src/lib/session-repository.ts::deleteConfirmed -->

<a id="queued-hermes-shutdown"></a>

For Advanced session generations enrolled in Hermes shutdown, Stop, Delete, and container Destroy can return `202` to acknowledge a queued request. This does not mean the container stopped or the row was deleted. The session catalog and existing status reads project `shutdownPhase` (`queued`, `saving`, `save-unconfirmed`, `consolidating`, `finishing`, or `memory-not-merged`), optional `pendingDelete`, and `retryingMemory` for the headless retry. Follow the generation and revision ordering on the same session; the projected display status can be `stopping` before formal teardown claims the native runtime. While recovering, `shutdownPhase: "save-unconfirmed"` identifies an unconfirmed save. A stopped `memory-not-merged` projection can include the recovery marker `mergeFailure: "no-snapshot"`. Ineligible or unresolved work can return `409`; the response does not authorize starting a second save or merge. No new polling endpoint is required. <!-- @impl: src/routes/session/shutdown.ts::maybeQueueShutdown --> <!-- @impl: src/lib/session-shutdown.ts::shutdownProjection -->

Consolidation `stage:reason` codes and the `default-model` cause are diagnostics for Cloudflare logs only. Owner-facing API responses, including action acknowledgements and errors, omit them; existing recovery state and actions are unchanged. See [REQ-SESSION-043](../../sdd/spec/session-lifecycle.md#req-session-043-queued-graceful-shutdown-and-memory-recovery). <!-- @impl: src/lib/session-shutdown.ts::shutdownProjection --> <!-- @impl: src/lib/session-repository.ts::logHermesFailure -->

Host `inference` diagnostics distinguish setup failure, HTTP rejection (including authentication and rate limits), transport or upstream failure, invalid response, and deadline. The Host checks cancellation on entry. If work throws in flight, an expired Host deadline takes precedence, then cancellation, then the classified failure. A native HTTP 401 reports `auth-rejected` without fallback. An invalid model response does not authorize publication or a receipt.

Inference stage prefixes `inference-edit` and `inference-repair` distinguish the initial file-agent turn from a structural repair. For example, `inference-edit:auth-rejected` identifies provider rejection during the initial edit. The Host validates file structure locally; older Hosts may still emit semantic-verifier codes. An unavailable configured default retains `inference:default-model`. No upstream body is exposed. <!-- @impl: host/src/hermes-shutdown-inference.ts::openShutdownRoute --> <!-- @impl: host/src/hermes-shutdown-merge.ts::runHermesShutdownMerge -->

The Host write deadline also bounds Worker dispatch. For up to five more seconds, an already-dispatched, uncanceled call can settle as a successful merge only with a verified receipt for the exact saved snapshot. A receipt-free `skipped` reply is accepted only before the cutoff. This does not extend the Host write deadline. `merge-coordination:deadline` means the call was not dispatched. `merge-acknowledgement:deadline` means the coordinator attempted it but did not observe a reply in time; this does not prove Host acceptance. `queue-recovery:deadline` does not establish that the call was attempted. On confirmed failure, the Worker emits `Hermes consolidation failed` with `data.sessionId`, `data.generation`, `data.intent`, `data.attempt` and `data.diagnostic`. In Cloudflare Observability, filter by the deployed Worker service, `message`, and `data.sessionId`, then match intent and `data.generation` (the current attempt generation, not the saved snapshot generation). Deployment sampling can omit that event; absence in Cloudflare does not mean success. <!-- @impl: scripts/ci/set-head-sampling.mjs::setHeadSampling --> <!-- @impl: src/lib/session-repository.ts::logHermesFailure --> <!-- @impl: src/container/index.ts::container --> <!-- @impl: src/container/session-shutdown-queue.ts::advanceShutdownQueue -->

The catalog and status reads may also project `snapshotUnavailable: true` when retention reported the store unavailable. The stored flag does not prove eviction or determine Retry eligibility on its own. A failed snapshot lookup during Retry is not a retention result. Unresolved publication may request readback without another merge. A known evicted snapshot cannot be retried. That status does not complete pending Delete. A Retry refused up front returns `409`; an accepted Retry can report the flag later through polling. <!-- @impl: src/lib/session-shutdown.ts::shutdownProjection --> <!-- @impl: src/routes/session/lifecycle.ts::app.post --> <!-- @impl: src/container/index.ts::retrySavedHermes -->

For a stopped session whose legacy versioned shutdown record is still `finishing`, Delete returns `409` <!-- @impl: src/routes/session/shutdown.ts::maybeQueueShutdown --> and Retry is unavailable. <!-- @impl: src/container/session-shutdown-queue.ts::acceptShutdown --> Once reconciled to `memory-not-merged`, <!-- @impl: src/container/session-shutdown-queue.ts::advanceShutdownQueue --> Retry requires a retained store and either a pinned digest or confirmed final save. If the admission check reports the store is not retained, Retry returns `409`. For retained storage without a confirmed checkpoint, `409` directs the user to Resume. <!-- @impl: src/routes/session/lifecycle.ts::app.post --> A merge still requires verified saved bytes. <!-- @impl: src/container/session-shutdown-queue.ts::acceptShutdown --> <!-- @impl: src/container/index.ts::retrySavedHermes --> Ordinary Delete still returns `409`; use the explicit [recovery Delete](#recovery-delete) action. <!-- @impl: src/routes/session/shutdown.ts::maybeQueueShutdown -->

A stopped record marked `merged` with a legacy versioned result already reports `memory-not-merged`: <!-- @impl: src/lib/session-shutdown.ts::shutdownProjection --> Retry can start without reconciliation under the same retention and verification rules, <!-- @impl: src/container/session-shutdown-queue.ts::acceptShutdown --> and Delete returns `409`. <!-- @impl: src/routes/session/shutdown.ts::maybeQueueShutdown --> A legacy receipt without a shutdown record does not by itself change status or block Delete. Neither form authorizes reseeding on Resume. See [REQ-SESSION-043](../../sdd/spec/session-lifecycle.md#req-session-043-queued-graceful-shutdown-and-memory-recovery) and [REQ-MEM-044](../../sdd/spec/memory.md#req-mem-044-consolidate-hermes-on-graceful-shutdown).

<a id="recovery-delete"></a>

Recovery Delete uses `discardMemory=<generation>:<revision>` to remove only the matching stopped row whose stored phase is `memory-not-merged`, with no active boundary work. The displayed phase alone is not sufficient. This neither retries consolidation nor removes R2 memory. Stale or ineligible state returns `409`; an absent or unowned row returns `404`. See [REQ-SESSION-043](../../sdd/spec/session-lifecycle.md#req-session-043-queued-graceful-shutdown-and-memory-recovery). <!-- @impl: src/routes/session/crud.ts::app -->

During a halt, ancillary status keeps `bucketMigrating: true`, omits `bucketMigrationPercent`, and includes `bucketMigrationHaltedAt` ([REQ-ENTERPRISE-021 AC5](../../sdd/spec/storage.md#req-enterprise-021-governed-mode-migration-safety-and-access-boundary)). A retry acknowledgment is not readiness. <!-- @impl: src/routes/session/lifecycle.ts::app.get -->

Migration retry returns `400 VALIDATION_ERROR` for a malformed timestamp, `409` with `{ code: "MIGRATION_RETRY_BLOCKED", error }` for a stale or unsafe attempt, and `429 RATE_LIMIT_ERROR` with `Retry-After` when limited to six attempts per owner per minute. <!-- @impl: src/routes/session/lifecycle.ts::app.post -->

The ancillary response may include a nonempty opaque `preseedUpgradeTarget` derived from the desired release or baked hash, sequence, mode, policy, and projection. This target stays stable across progress updates and supports page-local attempt suppression; it is neither applied state nor mutation authority. On the baked path a hash mismatch or an Enterprise session not yet stored as Advanced calls for reconciliation; a workload-owning session suppresses the upgrade offer. See [REQ-STOR-023](../../sdd/spec/storage.md#req-stor-023-managed-release-status-projection) AC6 and [REQ-SESSION-244](../../sdd/spec/session-lifecycle.md#req-session-244-lifecycle-polling-and-ancillary-scheduling) AC2.

While a managed release is `upgrading`, a valid progress record with the active release digest may add `managedReleaseProgress: { phase, completed, total }`; it is not matched against the full `preseedUpgradeTarget`. After application, ancillary status may briefly show `finalizing` as `upgrading` and attempts to clear that record. Concurrent reads or failed cleanup can repeat this display; progress is not proof that the release was applied. See [REQ-STOR-036](../../sdd/spec/storage.md#req-stor-036-managed-reconciliation-progress-reads) AC2/AC4.

Session responses normalize `workspace` to `terminal` or `vscode`; historical records without the field resolve to `terminal`, while new D1 records persist an explicit `terminal` or `vscode` workspace snapshot. The snapshot is immutable after creation and preference changes affect future sessions only ([REQ-IDE-048](../../sdd/spec/browser-ide.md#req-ide-048-default-workspace-and-dashboard-owned-vs-code-sessions)).

A successful stop ends Container vCPU, provisioned-memory, and local-disk metering once the Container sleeps. Local disk is ephemeral rather than hibernated state; a later start restores durable files from R2. This endpoint contract makes no zero-total-platform-cost claim: Workers, Durable Objects, R2, requests, logs, storage, and network usage may still be billable.

## Container Lifecycle

| Method | Path | Auth | Implements | Description |
|--------|----------|------|------------|-------------|
| POST | `/api/container/start` | Session cookie | [REQ-SESSION-007](../../sdd/spec/session-lifecycle.md#req-session-007-running-session-count-limited-per-tier), [REQ-SUB-007](../../sdd/spec/subscription.md#req-sub-007-quota-enforcement-at-session-start-402) | Start container (5 requests/user/minute; checks other workload-owning sessions and applicable SaaS compute quota; non-blocking) |
| POST | `/api/container/destroy` | Session cookie | [REQ-SESSION-009](../../sdd/spec/session-lifecycle.md#req-session-009-container-destroy-wipes-session-state) AC1–AC5; [REQ-SESSION-006](../../sdd/spec/session-lifecycle.md#req-session-006-user-can-stop-restart-and-delete-sessions) AC3/AC6 | Stop the captured D1 run and confirm stopped only after exit evidence; an already stopped run is a no-op. Retains the session row and R2 files. Eligible Advanced Hermes Destroy returns `202` on [queue acceptance](#queued-hermes-shutdown). |
| GET | `/api/container/startup-status` | Mode-aware active-user auth | [REQ-SESSION-017](../../sdd/spec/session-lifecycle.md#req-session-017-container-health-and-startup-status-api) AC2, AC3 | Poll startup progress |
| GET | `/api/container/health` | Session cookie | [REQ-SESSION-017](../../sdd/spec/session-lifecycle.md#req-session-017-container-health-and-startup-status-api) AC1 | Health check |

`GET /api/container/startup-status` returns a derived `stage`, numeric `progress`, human-readable `message`, and `details`. Its observable progress contract is:

| Stage | Progress | Condition |
|---|---:|---|
| `stopped` | 0 | D1 confirms the session is stopped; returns `confirmedStopped: true` and its `generation` before probing the SDK. |
| `stopped` | 0 | SDK state read failed. No `confirmedStopped`; this is not proof of exit. |
| `starting` | 10 | Platform state is not `running` or `healthy` |
| `starting` | 20 | Platform state is up but host health is unavailable |
| `syncing` | 30 | Initial sync is pending |
| `syncing` | 45 | Initial sync is active |
| `verifying` | 85 | Initial restore completed or was skipped, but Host terminal admission is pending |
| `mounting` | 90 | Terminal workspace: Host admits requests, but the applicable startup gate below is incomplete. VS Code workspace: code-server is still preparing. |
| `ready` | 100 | Terminal workspace: Host admission and the applicable startup gate below are ready. VS Code workspace: `editorReady` is true; `terminalServerOk` may remain false because no host PTY is created. |
| `error` | 0 | Required restore failed in VS Code or before the Host admits terminal requests; editor warming timed out; reported native Code startup failed (Stop before starting again); or the startup-status handler failed |

For managed Classic Pi Code, `details.terminalStartupQuestion: true` can accompany `mounting` when the Host reports a live startup question for the matching generation. It permits the admitted startup pane to show the question, not **Open**. See [REQ-SESSION-015 AC7](../../sdd/spec/session-lifecycle.md#req-session-015-container-port-readiness-gating-with-pre-warm-pre-condition).

Host admission is required for every terminal workspace. Reported native readiness for managed Classic Pi Code must match the Start generation. Other starts use the PTY prewarm result (older Hosts may omit it). Eligible Vibe bypasses prewarm when the Host also confirms initialization and restore completed or was skipped. Surface selection uses the effective surface, then the saved surface. <!-- @impl: src/routes/container/status.ts::app -->

For a Vibe-first launch, browser **Open** still waits for Chat readiness. <!-- @impl: web-ui/src/components/Layout.tsx::Layout -->

After verified restore, a pending, active, or failed save does not prevent first readiness in Terminal, Vibe, or VS Code. The workspace gate still applies. The `verifying`, `mounting`, and `ready` stages retain save errors in `details` when supplied by the Host ([REQ-SESSION-017 AC4](../../sdd/spec/session-lifecycle.md#req-session-017-container-health-and-startup-status-api)). `details.restoreWarning` reports omitted files or unavailable restore status independently of `details.syncStatus` and `details.syncError`. Readiness does not certify a complete restore ([REQ-STOR-262](../../sdd/spec/storage.md#req-stor-262-isolated-unreadable-r2-objects)). <!-- @impl: src/routes/container/status.ts::app -->

These are endpoint observations, not persisted lifecycle states. `details` identifies container, sync, host, terminal, editor (`editorReady`), and metric observations when available. A VS Code editor timeout returns retry guidance and persists `editorReadyError` for dashboard actions ([REQ-IDE-049](../../sdd/spec/browser-ide.md#req-ide-049-dashboard-vs-code-startup-and-recovery)).

Session creation may reject the enterprise agent allowlist or SaaS storage quota before writing a record. Start may reject an active bucket migration, an agent absent from the deployed image, the current concurrent-session policy check, or compute quota. The session-count check and later generation-bound D1 lifecycle claim are not atomic. Concurrent-session admission is explicitly best effort, so simultaneous starts may exceed the nominal per-user limit; deployment `max_instances` is a separate hard platform boundary. Enterprise currently follows the non-SaaS role-based resolver, while [issue #880](https://github.com/nikolanovoselec/codeflare/issues/880) tracks one role-independent Enterprise limit.

A successful Start returns the acknowledged `generation`; `starting` means the DO owns the asynchronous launch, not that ports are ready. `/startup-status` returns the observed `generation` on ordinary responses when a row was read; a handler-level `error` response can omit it. A D1-confirmed stop always includes it. <!-- @impl: src/routes/container/status.ts::app --> Only `ready` for the acknowledged generation completes that Start in the browser. Terminal Ready also returns the confirmed `revision` for that generation. <!-- @impl: src/routes/container/status.ts::app --> SDK startup failure does not establish stopped. See [Troubleshooting](troubleshooting.md#container-start-is-rejected-or-returns-to-stopped).

Startup status may include `details.repositoryRestoreRepos`, a list of `owner/repo` names from the launch’s restore targets. It can be omitted and does not report per-repository outcomes. See [REQ-GITHUB-326](../../sdd/spec/github.md#req-github-326-repository-names-in-resume-notices). <!-- @impl: src/routes/container/status.ts::app -->

## Pi Chat handoff

`POST /api/sessions` accepts optional `surface: "chat" | "terminal"` for eligible Classic Pi Terminal sessions. An explicit surface selects Terminal as the workspace kind. Otherwise creation uses the default workspace and, for eligible Pi sessions, saves the Dashboard’s surface preference. <!-- @impl: src/routes/session/crud.ts::app.post -->

`POST /api/container/start?sessionId=…` uses the saved surface for eligible Pi sessions, with Code as the fallback for legacy rows. An optional `surface` remains accepted for compatible Classic Pi starts but does not override the saved choice. Herdr uses the ordinary path without this field. A running session changes mode only through the explicit handoff. <!-- @impl: src/routes/container/lifecycle.ts::app.post -->

If Enterprise policy stops offering an installed Pi, omit `surface` to Start in Code without replacing the saved choice. Supplying an explicit `surface` returns `400 VALIDATION_ERROR`. See [REQ-AGENT-303 AC1](../../sdd/spec/agents.md#req-agent-303-session-surfaces-after-enterprise-pi-policy-changes). <!-- @impl: src/routes/container/lifecycle.ts::app.post -->

Session catalog and batch status return `effectivePiSurface` when known for the current generation, separately from the saved `piSurface`. Terminal startup Ready can include the effective surface in `details` for its acknowledged generation. <!-- @impl: src/routes/session/crud.ts::app --> <!-- @impl: src/routes/session/lifecycle.ts::app --> <!-- @impl: src/routes/container/status.ts::app -->

See [REQ-AGENT-276 AC6](../../sdd/spec/agents.md#req-agent-276-vibe-and-code-workspace-preference) for saved-mode selection. Start accepts an empty request body. Malformed nonempty JSON returns `400 VALIDATION_ERROR` before claiming the session. <!-- @impl: src/routes/container/lifecycle.ts::app.post -->

On Vibe Start or Resume, the browser can fetch build files before a running generation exists. These reads grant no session access. <!-- @impl: src/routes/pi-client.ts::piClient -->

| Method | Path | Auth | Implements | Description |
|---|---|---|---|---|
| GET | `/api/pi-client/manifest.json` | Signed in, Pi allowed | [REQ-AGENT-362](../../sdd/spec/agents.md#req-agent-362-classic-chat-startup-preparation) | Return the build fingerprint and module URLs with `no-store`. |
| GET | `/api/pi-client/:fingerprint/*` | Signed in, Pi allowed | [REQ-AGENT-362](../../sdd/spec/agents.md#req-agent-362-classic-chat-startup-preparation) | Serve packaged JavaScript modules with private, immutable caching for one year. |

Under [REQ-AGENT-272](../../sdd/spec/agents.md#req-agent-272-pi-chat-and-terminal-transcript-handoff), controls require the authenticated owner and current running generation. Mutations require the same origin and session CSRF protection. <!-- @impl: src/routes/pi-web.ts::handlePiWebRequest -->

| Method | Path | Auth | Implements | Description |
|---|---|---|---|---|
| POST | `/api/pi-web/:sessionId/_switch` | Owner session | [REQ-AGENT-272](../../sdd/spec/agents.md#req-agent-272-pi-chat-and-terminal-transcript-handoff) | Begin or reconcile a switch with `{ generation, requestId, target }`. |
| GET | `/api/pi-web/:sessionId/_switch` | Owner session | [REQ-AGENT-272](../../sdd/spec/agents.md#req-agent-272-pi-chat-and-terminal-transcript-handoff) | Observe status without acquiring a writer. An exact late Code receipt can confirm the original switch. During Chat opening without an attachment URL or startup question, `Prefer: wait=2` allows up to two seconds for attachment publication. <!-- @impl: host/src/pi-web-proxy.ts::control --> |
| POST | `/api/pi-web/:sessionId/_cancel` | Owner session | [REQ-AGENT-272](../../sdd/spec/agents.md#req-agent-272-pi-chat-and-terminal-transcript-handoff) | API-only cancellation before Abort is committed, with `{ generation, requestId }`. |
| POST | `/api/pi-web/:sessionId/g/:generation/a/:attachment/_intent` | Owner session | [REQ-AGENT-286](../../sdd/spec/agents.md#req-agent-286-classic-chat-conversation-selection) | In the active Chat attachment, submit `{ generation, cwd, action: "new" }` or `{ generation, cwd, action: "select", id }` for an eligible saved conversation. `202 Accepted` starts a change; observe `_switch` for the replacement attachment. Selecting the bound transcript returns `204 No Content` without replacing the attachment. <!-- @impl: host/src/pi-web-proxy.ts::createPiWebProxy --> |

`POST _switch` returns `202` with a phase snapshot, not a completion receipt. `POST _cancel` returns `200` with a phase snapshot when cancellation is accepted. <!-- @impl: host/src/pi-web-proxy.ts::control -->

Under [REQ-AGENT-276 AC8](../../sdd/spec/agents.md#req-agent-276-vibe-and-code-workspace-preference), `GET _switch` applies a new valid current-generation receipt before acknowledging completion. It strips private receipts and ignores receipts for other generations. <!-- @impl: src/routes/pi-web.ts::handlePiWebRequest -->

- A stale request generation or a superseded receipt for the requested generation returns `409` with an `{ error }` body, not a phase snapshot. <!-- @impl: src/routes/pi-web.ts::handlePiWebRequest -->
- Other in-generation switch conflicts and disallowed cancellations return `409` with the Host’s current phase snapshot. <!-- @impl: host/src/pi-web-proxy.ts::control -->

`GET _switch` requires a `generation` query and accepts an optional UUID `requestId`. The UUID is validated, not used as a filter. Compare the returned `requestId` with the submitted attempt before attributing a result to it. <!-- @impl: src/routes/pi-web.ts::handlePiWebRequest --> <!-- @impl: host/src/pi-web-proxy.ts::control -->

Status has `phase` and `surface`, optionally `target`, `requestId`, `chatUrl` and `codeConversationId`. A live Code writer identifies the native conversation by `codeConversationId`; Vibe uses the `session` in the current attachment URL. Neither identifies a saved message. `waiting` drains admitted dispatches and permits cancel; `stopping` commits native Abort and awaits settlement. Both retain the source and block new prompts. `releasing` and `opening` do not confirm the destination; `complete` does. `uncertain` is not release. <!-- @impl: host/src/pi-web-handoff.ts::createPiWebHandoff -->

If the Host detects a missing primary terminal before a Vibe-to-Code switch, it reports `phase: "failed"`, `surface: "chat"`, `target: "terminal"` with the original Chat attachment. No Abort or writer transfer takes place. <!-- @impl: host/src/pi-web-handoff.ts::createPiWebHandoff -->

An explicit Vibe-to-Code switch [shares one retry](../../sdd/spec/agents.md#req-agent-311-vibe-to-code-switch-recovery) across transient Abort and idle-check failures unless Chat work is already unconfirmed. If normal release fails, the Host can terminate the workspace’s Chat services only after verifying the saved binding. If the Host cannot confirm service exit or transcript identity, status remains `uncertain` and Code stays closed. Completion with `resumedFromSavedBranch: true` means Code opened the last saved branch, which may differ from the selection in Chat. Interrupted work is not replayed.

A failed Chat open can retry the same request only after the attempted writer has exited. If an [explicit Chat conversation change](../../sdd/spec/agents.md#req-agent-286-classic-chat-conversation-selection) fails to prepare the transcript after the old writer releases, status includes `recovery: "reopen-session"`. Stop and reopen instead of retrying the conversation change. <!-- @impl: host/src/pi-web-handoff.ts::createPiWebHandoff -->

The stock app and event WebSockets use `/api/pi-web/:sessionId/g/:generation/a/:attachment/`. Retired attachments are rejected even when a later selection reopens the same transcript in the same generation. The scope never wakes a replacement container. <!-- @impl: src/routes/pi-web.ts::handlePiWebRequest --> <!-- @impl: host/src/pi-web-proxy.ts::createPiWebProxy -->

Under that attachment prefix, use query-free `GET api/machines/local/sessions/unread`, or `POST api/machines/local/sessions/:id/unread` and `POST api/machines/local/sessions/:id/unread/acknowledge`. Successful snapshots contain `catalogId`, `catalogRevision`, and `sessions`; rows are limited to the bound conversation and workspace. If the attachment is superseded before filtering a valid successful snapshot, `sessions` is empty. A successful upstream reply with malformed JSON, an invalid envelope, or a body over the unread-response byte limit instead returns `503` ([REQ-AGENT-272](../../sdd/spec/agents.md#req-agent-272-pi-chat-and-terminal-transcript-handoff)). <!-- @impl: host/src/pi-web-proxy.ts::createPiWebProxy -->

If a reused connection resets before response headers, the Host can retry a static asset read or query-free unread catalog GET once on a fresh connection. Session mutations and transcript-opening reads use a fresh socket on their first dispatch and are never replayed ([REQ-AGENT-283](../../sdd/spec/agents.md#req-agent-283-initial-chat-service-recovery)).

The same prefix exposes a separate `GET _attention` WebSocket upgrade for an owner’s ready Chat attachment at the exact same origin. It sends fixed attention events and a [workflow-state snapshot](terminal-and-ide.md#terminal-ownership-and-transport) when confirmed native writer state is available for the current attachment ([REQ-AGENT-317](../../sdd/spec/agents.md#req-agent-317-native-workflow-state-for-vibe-chat)). It accepts event dispositions and display acknowledgements.

`todo-open` requests a bounded task list for that same confirmed attachment. Only the requesting socket receives `todo-list`, correlated by `requestId`. `tasks: []` means confirmed empty; `tasks: null` means unavailable. `revision` can be `null` when no view is confirmed. Alongside workflow flags, the broadcast includes `running` and `queued` counts when [background agents](../../sdd/spec/agents.md#req-agent-334-vibe-background-agent-activity) are active. It never includes agent identities, prompts or results.

`todo-close` ends observation only for its matching request ID. While the same branch stays confirmed, changed tasks arrive as another `todo-list` on that ID, after any changed workflow flags. Identical confirmed task projections send no list update.

A branch change, loss of a confirmed view or missing branch identity on a changed revision sends `todo-invalidated` even when workflow flags stay unchanged. On `todo-invalidated` for the open request, clear the list and request again with a fresh ID if still open. Ignore replies and invalidations for older IDs ([REQ-AGENT-317 AC5](../../sdd/spec/agents.md#req-agent-317-native-workflow-state-for-vibe-chat)). Disconnect or Host attachment revocation discards the task view without waiting for a revision frame. Replacing the iframe document also prevents delivery to the old document, even before the replacement finishes loading. <!-- @impl: web-ui/src/components/PiWebChat.tsx::PiWebChat -->

These messages cannot mutate tasks. The socket is not a stock event stream or a PTY connection ([REQ-TERM-028 AC5](../../sdd/spec/terminal.md#req-term-028-notification-reconnect-reconciliation-and-cancellation)). <!-- @impl: host/src/pi-web-proxy.ts::createPiWebProxy -->

For [REQ-AGENT-317 AC6–7](../../sdd/spec/agents.md#req-agent-317-native-workflow-state-for-vibe-chat), the first unanswered Todo read retires its ID and clears stale flags before the single popup-driven reconnect. A fresh snapshot allows a new current-branch read, not replay.

If the replacement read times out, the popup stays unavailable until dismissed, and the client clears the flags. Its `todo-close` with `refreshWorkflow: true` requests current flags on the same socket. If none are immediately available, the refresh waits for valid evidence without closing the socket itself. Normal revocation still applies. A confirmed snapshot can restore controls even if its flags are unchanged. It carries no tasks and does not restart the exhausted read.

For `dialogs/answer` and `dialogs/cancel`, the proxy clears only input alerts pending when the request was forwarded for that attachment, and only if it can confirm `result: "closed"`. The Host releases admission when the request finishes or at the five-second disconnect deadline, whichever comes first, even before upstream headers arrive. At that deadline it aborts unfinished upstream work. The normal upstream timeout may fire earlier when armed; during Chat opening, these requests use the startup signal instead. A stale response can return HTTP `200` and clears nothing; a truncated reply also clears nothing. Later alerts and Goal-blocked alerts are unaffected ([REQ-TERM-028 AC7](../../sdd/spec/terminal.md#req-term-028-notification-reconnect-reconciliation-and-cancellation)). The proxy forwards the stock status and body even if the reply exceeds the 1 MiB inspection limit; an oversized receipt does not clear alerts.

[Provider sign-in](../../sdd/spec/agents.md#req-agent-304-vibe-provider-sign-in) uses profile-scoped routes under `api/machines/local/auth/` within that prefix. `GET providers?mode=login` lists provider IDs and sign-in types. `POST oauth` and `POST api-key/interactive` accept `{ providerId }` and return a `flowId`. The [pinned Pi Web package](https://registry.npmjs.org/@jmfederico/pi-web/-/pi-web-1.202612.6.tgz) defines these shapes in `package/dist/server/sessions/authRoutes.js`, `authService.js`, and `oauthLoginFlowService.js` in the same directory.

Poll `GET oauth/:flowId` for progress and the current `prompt.requestId` or `select.requestId`. Send `{ requestId, value }` to `POST oauth/:flowId/respond`. For a text prompt, use the entered text; for a choice, use the exact `select.options[].value`, not its label. Use a bodyless `POST oauth/:flowId/cancel` to cancel.

Writes require same origin and the active Chat attachment. A sign-in transport failure alone does not block switching to Terminal; normal transcript release checks still apply. See the [manual sign-in check](terminal-and-ide.md#check-stale-frames-and-native-questions). <!-- @impl: host/src/pi-web-proxy.ts::createPiWebProxy -->

[Private input](../../sdd/spec/agents.md#req-agent-323-vibe-private-input-and-bounded-history) uses query-free `POST api/paired-plugin-backends/private-input/projects/:project/workspaces/:workspace/{status,submit,cancel,notify}` within the same prefix. The Host checks same origin and the ready attachment's project, workspace and transcript before forwarding the bounded request. For `submit`, the Host returns `400` before forwarding an empty value or one larger than 64 KiB in UTF-8, independently of the JSON envelope limit. The Host checks status before forwarding the value, and Pi Web checks the recorded destination and request before writing. This is not a generic paired backend API. <!-- @impl: host/src/pi-web-proxy.ts::createPiWebProxy -->

A status snapshot carries `active`. A completed Submit receipt with `record.status: "saved"` carries a boolean `delivered`, which reports agent notification, not whether the file was saved. A historical `saved` snapshot does not indicate a new write: the Host neither forwards the value nor refreshes idle activity. An unusable acknowledgement after Submit dispatch leaves the writer unconfirmed for handoff. After an uncertain Save, use `status` rather than resubmitting. <!-- @impl: host/src/pi-web-proxy.ts::privateInputReceipt --> <!-- @impl: host/src/pi-web-proxy.ts::createPiWebProxy -->

Within that prefix, `POST api/sessions/:piSessionId/attachments` saves composer attachments only for the active Chat conversation and workspace. New uploads are refused during handoff. Under [REQ-AGENT-274 AC4 and AC7](../../sdd/spec/agents.md#req-agent-274-stock-pi-chat-controls), save-to-workspace and inline-image `POST …/prompt` requests share a 65 MiB JSON body cap (`413`), 16 attachments (`400`), and 50 MB aggregate decoded bytes (`413`). Rejected requests do not save files or start a turn. Prompt metadata retains its separate 1 MiB limit. <!-- @impl: host/src/pi-web-proxy.ts::createPiWebProxy -->

Within the attachment prefix, `POST api/sessions/:piSessionId/commands/run` accepts `{ cwd, text }` for the bound session and exact workspace. Only the active Chat writer may start command work; empty command text and stock Clone or Fork are rejected. For successful non-`/tree` responses, the Host accepts up to 1 MiB of JSON with type `done` or `unsupported`; invalid or oversized results return `503`. Only `done` refreshes idle activity. `/tree` streams its potentially large, read-only snapshot without refreshing activity. [REQ-AGENT-285](../../sdd/spec/agents.md#req-agent-285-scoped-slash-commands-in-pi-chat). <!-- @impl: host/src/pi-web-proxy.ts::createPiWebProxy -->

`POST api/sessions/:piSessionId/commands/respond` forwards the stock response without rewriting its status or body. While connected, the Host inspects up to 1 MiB of a successful response for a `type: "done"` receipt. If the browser disconnects, the Host stops draining the response body once upstream headers arrive. Unlike dialog answer and cancel, this route does not start a deadline before headers. A confirmed `done` refreshes idle activity and clears the dispatch-time attention snapshot for the unchanged attachment, including pending Goal-blocked alerts. <!-- @impl: host/src/pi-web-proxy.ts::createPiWebProxy -->

## Operator Activities

Browser routes use a verified human session: Cloudflare Access on Enterprise or the app-signed GitHub session on onboarding (Dispatcher only). The `/operator-webhook/` routes are Enterprise-only and use the bearer credentials listed below, not browser sessions.

### Operator chat proposals

[REQ-OPERATOR-245](../../sdd/spec/operators.md#req-operator-245-browser-approval-of-operator-proposals) defines an owner-only exchange, **not** a private creation grant or action endpoint. The browser opens it only for a trusted send in a running ordinary Pi workspace. Each browser call is a same-origin `POST` to `/api/operator-activities/agent-requests/:sessionId/` plus the suffix below. It requires the authenticated owner, mutation CSRF checks and Operator use, shared management or platform administrator access. These routes confer no other rights.

Every body includes `{generation, requestHash, submission}`. `requestHash` is the lowercase SHA-256 of the trimmed UTF-8 prompt, not the prompt itself. `submission` is the existing generation, 16-digit send sequence and UUID joined with dots.

| Suffix | Additional fields | Success |
|---|---|---|
| `open` | None | `{expiresAt}` in Unix milliseconds, at most 15 minutes and never later than the original login expiry. |
| `next` | None | `{state:"idle"}` or `{state:"proposal",id,command}`. |
| `claim` | `id` (UUID) | `{claimed:true}` exactly once. A lost response never restores a claim. |
| `answer` | `id`, `result` (safe JSON) | `{saved:true}` only for that claimed proposal; no overwrites. |
| `close` | None | `{closed:true}` ends the exchange. |

Only the ordinary workspace interceptor accepts `POST https://operator.internal/v1/private/propose` with `{id,command:{action,...}}` or `/v1/private/answer` with `{id}`. Both require `x-codeflare-request` (the same hash) and `x-codeflare-submission` (the same submission). Both return `{state:"pending"}` or `{state:"answered",result}`. There is no public proxy. Browser `next` and internal `answer` wait up to 15 seconds for a change. The existing grant-free internal `/v1/private/cancel` with `{}` and those headers stops that exact submission.

Commands are untrusted data. Only the browser validates the closed command, shows its details, obtains explicit approval for each change and uses existing authenticated APIs. Never forward credentials, cookies, raw transcripts or arbitrary HTTP requests. Bodies are bounded to 64 KiB, 16 levels and 4,096 JSON values. One operation can be outstanding, with up to 32 distinct IDs per turn. Only the current reply is available; read it before proposing the next operation. A retry of the same ID and command cannot enqueue another action. Never replay a claim or an uncertain change. A later accepted submission supersedes the older grant or exchange. Closure, expiry or Registry eviction loses proposal data without resetting the submission order.

### Activity routes

These routes implement [REQ-OPERATOR-016](../../sdd/spec/operators.md#req-operator-016-durable-activity-admission-and-cleanup), [REQ-OPERATOR-017](../../sdd/spec/operators.md#req-operator-017-durable-drive-generations), [REQ-OPERATOR-018](../../sdd/spec/operators.md#req-operator-018-request-attached-operator-orchestration), [REQ-OPERATOR-006](../../sdd/spec/operators.md#req-operator-006-capability-authenticated-webhook-activity), [REQ-OPERATOR-026](../../sdd/spec/operators.md#req-operator-026-managed-webhook-edge-bypass), [REQ-OPERATOR-029](../../sdd/spec/operators.md#req-operator-029-capability-authenticated-webhook-edge), [REQ-OPERATOR-031](../../sdd/spec/operators.md#req-operator-031-non-consuming-webhook-observation), [REQ-OPERATOR-027](../../sdd/spec/operators.md#req-operator-027-owned-activity-user-surface), [REQ-OPERATOR-033](../../sdd/spec/operators.md#req-operator-033-activity-surface-resilience), and [REQ-OPERATOR-217](../../sdd/spec/operators.md#req-operator-217-owned-activity-browser-lifetimes).

| Method | Path | Auth | Implements | Description |
|---|---|---|---|---|
| POST | `/api/operator-activities` | Verified Enterprise or onboarding session, CSRF | [REQ-OPERATOR-018](../../sdd/spec/operators.md#req-operator-018-request-attached-operator-orchestration) AC3 | Prepare an activity and issue its start capability. <!-- @impl: src/operators/orchestrator.ts::prepareOperatorActivity --> |
| GET | `/api/operator-activities/notifications/counts` | Verified Enterprise or onboarding administrator or user with shared Use access | [REQ-OPERATOR-059](../../sdd/spec/operators.md#req-operator-059-new-activity-observation) | No-store counts of owned runs, available updates and requested changes. Only administrators receive pending submission counts. Enterprise retains legacy shared Use when grants are unconfigured. Ineligible callers receive 404, not zero counts. Set `X-Operator-Run-Receipt: 1` to receive `runReceipt` when the run count is nonzero. |
| POST | `/api/operator-activities/notifications/read` | Verified owner with shared Use access, CSRF | [REQ-OPERATOR-059](../../sdd/spec/operators.md#req-operator-059-new-activity-observation) | Send `{receipt: runReceipt}` to acknowledge all current run notifications across pages. Returns `{marked: true}`. On 409, refresh counts and confirm again. History and other notification types are unchanged. |
| GET | `/api/operator-activities` (`?limit=5[&after=<activityId>]`) | Verified Enterprise or onboarding session | [REQ-OPERATOR-027](../../sdd/spec/operators.md#req-operator-027-owned-activity-user-surface) | List owner-scoped activity summaries, optionally five per page. |
| GET | `/api/operator-activities/installations/:installationId/submission` | Creator, Use and Create private | [REQ-OPERATOR-236](../../sdd/spec/operators.md#req-operator-236-private-creator-submission) | Review the immutable package and read private submission status, feedback and revision. |
| POST | `/api/operator-activities/installations/:installationId/submission` | Same owner and rights, CSRF | [REQ-OPERATOR-236](../../sdd/spec/operators.md#req-operator-236-private-creator-submission) | [Submit for review](operators.md#submit-a-private-release-for-review) with `{releaseId, revision, controlsRevision, submissionRevision, bundleDigest, manifestDigest, description}`. Returns the new submission revision (201). Resubmit only after changes were requested. Correcting a follow-up GitHub proposal requires verified read access to the original repository. |
| POST | `/api/operator-activities/installations/:installationId/submission/github` | Original creator, Use and Create private, current GitHub connection, CSRF | [REQ-OPERATOR-236](../../sdd/spec/operators.md#req-operator-236-private-creator-submission) | [Check a newer GitHub release or submit it for review](#github-release-submissions). Checking never submits or installs a build. |
| GET | `/api/operator-management/submissions` | Platform administrator | [REQ-OPERATOR-237](../../sdd/spec/operators.md#req-operator-237-administrator-submission-review) | Flat agent cursor: five reviews. [Administrator views](#submission-queue-views) group by Operator, page version history or return one exact review. No private installation data. |
| POST | `/api/operator-management/submissions/:submissionId` | Current platform administrator, CSRF | [REQ-OPERATOR-237](../../sdd/spec/operators.md#req-operator-237-administrator-submission-review) | Supply `{revision, controlsRevision, bundleDigest, manifestDigest, decision}`. Use `changes` with `feedback` or `approve` without feedback. Approval is specific to one submission and does not publish. Publish via the existing versioned publication endpoint with the returned Catalog operator ID and submission ID as release ID. |
| GET | `/api/operator-activities/catalog` | Current Use, audience and curated policy | [REQ-OPERATOR-067](../../sdd/spec/operators.md#req-operator-067-verified-catalog-identity-and-search), [REQ-OPERATOR-235](../../sdd/spec/operators.md#req-operator-235-personal-catalog-activation), [REQ-OPERATOR-248](../../sdd/spec/operators.md#req-operator-248-personal-catalog-updates) AC1–2 | [Catalog](operators.md#activate-a-catalog-release) returns `{items, total, cursor}` in pages of five. Optional `search` (≤256 characters) and `cursor` (last visible release ID). Use `release` alone for one version or `updates=1` for [eligible updates](#personal-catalog-updates). Unavailable versions or cursors return `404`. <!-- @impl: src/routes/operator-activities.ts::app --> |
| POST | `/api/operator-activities/catalog/:releaseId/activate` | Same current eligibility, CSRF | [REQ-OPERATOR-235](../../sdd/spec/operators.md#req-operator-235-personal-catalog-activation), [REQ-OPERATOR-226](../../sdd/spec/operators.md#req-operator-226-installed-role-and-activation-projection), [REQ-OPERATOR-248](../../sdd/spec/operators.md#req-operator-248-personal-catalog-updates) AC3–5 | Send the reviewed release’s `{operatorId, revision, controlsRevision, publicationRevision}` to create a personal copy (`201`). Add `replace: {id, revision, reviewed: true}` to switch one (`200`). Returns `{id, revision, enabled: false}`. [Reviewed updates](#personal-catalog-updates) also pin the installed release. <!-- @impl: src/routes/operator-activities.ts::catalogActivation --> <!-- @impl: src/routes/operator-activities.ts::app --> |
| POST | `/api/operator-activities/agent-requests/:sessionId` | Authenticated owner, CSRF, Use + Create private and private limits. Only local builds require the local-build opt-in. | [REQ-OPERATOR-238](../../sdd/spec/operators.md#req-operator-238-owner-delegation-to-a-coding-session) | [Create with Codeflare](operators.md#create-with-codeflare): `{generation, submission, requestHash, scope}`. Only panel handoff adds `text` and `destination: {surface, conversation}`. SHA-256 binds trimmed UTF-8 input. No credential, authority, schedule or installation input. Returns 201 `{id, expiresAt}` for authorization, not delivery. |
| POST | `/api/operator-activities/agent-requests/:sessionId/delivery` | Same authenticated owner, CSRF, Use + Create private | [REQ-OPERATOR-238](../../sdd/spec/operators.md#req-operator-238-owner-delegation-to-a-coding-session) | `{generation, id}` reads only that grant. Returns `{id, generation, destination, state: "pending"}` or `state: "saved"` with `entryId` for the newly persisted user message. Missing, stale or revoked bindings return 404. Only this read may be repeated after an uncertain handoff. |
| POST | `/api/operator-activities/agent-requests/:sessionId/cancel` | Same authenticated owner and CSRF | [REQ-OPERATOR-238](../../sdd/spec/operators.md#req-operator-238-owner-delegation-to-a-coding-session) | `{generation, id}` revokes that request and requests cancellation of its original Activity. Returns `{revoked:true}` or 404 for an unavailable binding. No rollback or replay. |
| POST | `/api/operator-activities/packages/github` | Use + Create private, private limits, owner GitHub connection, CSRF | [REQ-OPERATOR-044](../../sdd/spec/operators.md#req-operator-044-github-immutable-package-acquisition), [REQ-OPERATOR-233](../../sdd/spec/operators.md#req-operator-233-private-package-installation-and-correction) | `{repositoryUrl, installationName?}`. [Verify and install](operators.md#import-from-github) the newest immutable release disabled. Returns 201 `{id, name, version, trust: "github-release", repositoryUrl, requestedCapabilities}`. Unavailable credentials, verification, existing copy or policy conflict return 409. No PAT, branch, owner or runtime grants accepted. |
| POST | `/api/operator-activities/packages` | Use + Create private, administrator local-build policy, private limits, CSRF | [REQ-OPERATOR-220](../../sdd/spec/operators.md#req-operator-220-deterministic-operator-package-compilation), [REQ-OPERATOR-233](../../sdd/spec/operators.md#req-operator-233-private-package-installation-and-correction) | Send `application/zip` or three `multipart/form-data` file parts with matching field and file names. Optional `X-Operator-Installation-Name`: UTF-8 percent-encoded copy name. [Limits and trust](operators.md#private-builds-and-zips). Returns 201 `{id, name, version, trust: "local-build", requestedCapabilities}` for a disabled private installation without execution. |
| GET | `/api/operator-activities/installations` (`?cursor=<installationId>` or `?focus=<ownedCatalogInstallationId>`) | Verified Enterprise or onboarding user; invocation or eligible shared management visibility | [REQ-OPERATOR-086](../../sdd/spec/operators.md#req-operator-086-dropdown-runs-and-installed-workspace) | List bounded installed metadata without granting execution. |
| GET | `/api/operator-activities/installations/:installationId/settings` | Verified private owner with Use and invocation rights | [REQ-OPERATOR-226](../../sdd/spec/operators.md#req-operator-226-installed-role-and-activation-projection) | Read the revision and owner’s configuration. |
| POST | `/api/operator-activities/installations/:installationId/configure` | Same owner and CSRF | [REQ-OPERATOR-226](../../sdd/spec/operators.md#req-operator-226-installed-role-and-activation-projection) | Save `{revision, configuration}` and disable this copy. |
| POST | `/api/operator-activities/installations/:installationId/enable` | Same owner and CSRF | [REQ-OPERATOR-226](../../sdd/spec/operators.md#req-operator-226-installed-role-and-activation-projection) | Apply `{revision, enabled}`. Check required connections on enable. Disable retires the schedule and fences prior work without changing saved settings. Return the new revision and enabled flag without starting work. |
| POST | `/api/operator-activities/installations/:installationId/rename` | Verified private owner, Use, invocation rights and CSRF | [REQ-OPERATOR-243](../../sdd/spec/operators.md#req-operator-243-personal-copy-identity-and-removal) | `{revision, expectedName, installationName}` → `{id, revision, installationName}`. The label changes without incrementing the configuration revision. Catalog copies cannot be renamed here. |
| POST | `/api/operator-activities/installations/:installationId/remove` | Verified personal owner, Use, current access and CSRF | [REQ-OPERATOR-243](../../sdd/spec/operators.md#req-operator-243-personal-copy-identity-and-removal) | `{revision, expectedName, confirmed: true}` → `{id, removed: true}`. Retire only this private or Catalog copy and its schedule; keep history and claims. Unresolved admissions return `409 OPERATOR_WORK_OUTSTANDING`. |
| POST | `/api/operator-activities/installations/:installationId/dismiss` | Verified viewer: eligible assigned runner, eligible assigned manager or platform administrator; CSRF | [REQ-OPERATOR-249](../../sdd/spec/operators.md#req-operator-249-shared-installation-dismissal) AC3–4, [REQ-OPERATOR-250](../../sdd/spec/operators.md#req-operator-250-persistent-shared-assignments) AC2 | `{revision, expectedName, confirmed: true}` → `200 {id, removed: true}`. Hide this [shared entry](operators.md#manage-your-copy) for the caller only. A stale name or revision, or a required assignment, returns `409 CONFLICT`. See [visibility rules](#shared-installation-visibility). <!-- @impl: src/routes/operator-activities.ts::app.post('/installations/:installationId/dismiss', --> |
| POST | `/api/operator-management/installations/:installationId/persistence` | Reverified platform administrator only, CSRF | [REQ-OPERATOR-250](../../sdd/spec/operators.md#req-operator-250-persistent-shared-assignments) AC1–2 | `{revision, operatorRevision, persistenceRevision, persistent}` → `200 {persistent, persistenceRevision}`. Set [Persistent](operators.md#manage-your-copy) for one shared configuration. Stale installation, Operator, persistence or controls revisions return `409 CONFLICT`. See [visibility rules](#shared-installation-visibility). <!-- @impl: src/routes/operator-management.ts::app.post('/installations/:installationId/persistence', --> |
| GET | `/api/operator-activities/installations/:installationId/preview` | Verified Enterprise or onboarding user and invocation grant | [REQ-OPERATOR-099](../../sdd/spec/operators.md#req-operator-099-installed-review-invocation-and-presentation), [REQ-OPERATOR-244](../../sdd/spec/operators.md#req-operator-244-saved-repository-review) | Read the current enabled/approved pin's guided input contract and installation `revision`. |
| POST | `/api/operator-activities/automatic/deactivation` | Eligible personal owner, current Use, Schedule, invocation and automation rights, CSRF | [REQ-OPERATOR-240](../../sdd/spec/operators.md#req-operator-240-personal-schedule-consent) | Same `{installationId, revision}` as activation. Stops the previous personal schedule and returns the new `{revision}` without disabling manual execution. |
| POST | `/api/operator-activities/automatic/activation` | Eligible personal owner or shared administrator, Schedule, invocation, automation rights, CSRF | [REQ-OPERATOR-216](../../sdd/spec/operators.md#req-operator-216-explicit-application-schedule-activation), [REQ-OPERATOR-240](../../sdd/spec/operators.md#req-operator-240-personal-schedule-consent) | Activate the declared installation schedule at the supplied revision. |
| POST | `/api/operator-activities/read` | Session, exact owner, CSRF | [REQ-OPERATOR-059](../../sdd/spec/operators.md#req-operator-059-new-activity-observation) | Acknowledge admissions through an observed sequence without collecting results. |
| GET | `/api/operator-activities/:activityId` | Session and exact owner | [REQ-OPERATOR-027](../../sdd/spec/operators.md#req-operator-027-owned-activity-user-surface), [REQ-OPERATOR-227](../../sdd/spec/operators.md#req-operator-227-owned-activity-detail-and-result-reads) | Read one bounded activity detail. |
| POST | `/api/operator-activities/:activityId/start` | Session, exact owner, CSRF | [REQ-OPERATOR-016](../../sdd/spec/operators.md#req-operator-016-durable-activity-admission-and-cleanup), [REQ-OPERATOR-018](../../sdd/spec/operators.md#req-operator-018-request-attached-operator-orchestration), [REQ-OPERATOR-036](../../sdd/spec/operators.md#req-operator-036-owned-activity-user-mutations) AC2–AC3 | Admit and schedule one winning direct drive. |
| POST | `/api/operator-activities/:activityId/continue` | Session, exact owner, CSRF | [REQ-OPERATOR-017](../../sdd/spec/operators.md#req-operator-017-durable-drive-generations), [REQ-OPERATOR-027](../../sdd/spec/operators.md#req-operator-027-owned-activity-user-surface) | Schedule a new generation for durable waiting work. |
| POST | `/api/operator-activities/:activityId/cancel` | Session, exact owner, CSRF | [REQ-OPERATOR-016](../../sdd/spec/operators.md#req-operator-016-durable-activity-admission-and-cleanup), [REQ-OPERATOR-036](../../sdd/spec/operators.md#req-operator-036-owned-activity-user-mutations) AC1 | Fence the owned drive without overstating cleanup. |
| GET | `/api/operator-activities/:activityId/result` | Session and exact owner | [REQ-OPERATOR-227](../../sdd/spec/operators.md#req-operator-227-owned-activity-detail-and-result-reads) | Read the owned result without resuming execution. |
| POST | `/api/operator-activities/:activityId/result` | Session, exact owner, CSRF | Source-only collection contract | Collect a completed or failed browser result. |
| GET | `/api/operator-activities/diagnostics/v2/raw` | Verified current human administrator and original owner | [REQ-OPERATOR-228](../../sdd/spec/operators.md#req-operator-228-original-owner-protected-raw-log-readback) AC1 | Discover authenticated private archive locators for one observation or Activity generation. |
| GET | `/api/operator-activities/diagnostics/v2/raw/export` | Same current administrator and original owner | [REQ-OPERATOR-228](../../sdd/spec/operators.md#req-operator-228-original-owner-protected-raw-log-readback) AC1–AC2 | Stream one verified unredacted archive; a final completion frame certifies the export. |
| GET | `/api/operator-activities/:activityId/diagnostics` | Verified Enterprise or onboarding session and exact owner | [REQ-OPERATOR-080](../../sdd/spec/operators.md#req-operator-080-owned-dispatcher-lifecycle-readback) | Passive parent lifecycle metadata. SDK storage is unavailable. Use v2 for assessment and delivery evidence. |
| GET | `/api/operator-activities/:activityId/diagnostics/v2` | Verified Enterprise or onboarding session and exact owner | [REQ-OPERATOR-081](../../sdd/spec/operators.md#req-operator-081-retained-dispatcher-causal-evidence), [REQ-OPERATOR-083](../../sdd/spec/operators.md#req-operator-083-retained-diagnostic-readback) | Retained cause/gap, original binding, fence, source capabilities and recorder health. |
| GET | `/api/operator-activities/:activityId/diagnostics/v2/history` | Same exact owner | [REQ-OPERATOR-081](../../sdd/spec/operators.md#req-operator-081-retained-dispatcher-causal-evidence), [REQ-OPERATOR-083](../../sdd/spec/operators.md#req-operator-083-retained-diagnostic-readback) | Bounded retained metadata page; one optional opaque cursor. |
| GET | `/api/operator-activities/:activityId/diagnostics/v2/records/:recordId` | Same exact owner | [REQ-OPERATOR-081](../../sdd/spec/operators.md#req-operator-081-retained-dispatcher-causal-evidence), [REQ-OPERATOR-083](../../sdd/spec/operators.md#req-operator-083-retained-diagnostic-readback) | One retained record and its available bounded failure/terminal capsule. |
| GET | `/api/operator-activities/:activityId/diagnostics/v2/export` | Same exact owner | [REQ-OPERATOR-081](../../sdd/spec/operators.md#req-operator-081-retained-dispatcher-causal-evidence), [REQ-OPERATOR-083](../../sdd/spec/operators.md#req-operator-083-retained-diagnostic-readback) | Resumable public metadata parts with snapshot/part digests; not an unbounded download. |
| POST | `/operator-webhook/v1/activities/claims/discovery` | Signed protected Action OIDC bearer, bounded JSON | [REQ-OPERATOR-215](../../sdd/spec/operators.md#req-operator-215-protected-action-discovery) | Discover an actor-bound match without consuming the handoff or returning capabilities. |
| POST | `/operator-webhook/v1/activities/claims/boundary` | Signed protected Action OIDC bearer and bounded JSON claim | [REQ-OPERATOR-054](../../sdd/spec/operators.md#req-operator-054-protected-action-claim-and-stop-fence) | Claim the exact prepared Action start handoff once. |
| POST | `/operator-webhook/v1/activities/claims/publication` | Signed protected Action OIDC bearer and bounded JSON intent | [REQ-OPERATOR-055](../../sdd/spec/operators.md#req-operator-055-pr-wide-publication-ordering) | Reconcile an opaque PR-wide effect receipt; no GitHub write or publication credential. |
| POST | `/operator-webhook/v1/activities/claims/publication-preparation` | Signed protected Action OIDC bearer and bounded JSON binding | [REQ-OPERATOR-056](../../sdd/spec/operators.md#req-operator-056-independent-review-publication) | Read the frozen owner-backed publication projection for an already collected terminal result; no publication write. |
| POST | `/operator-webhook/v1/activities/:activityId/start` | Activity start bearer capability | [REQ-OPERATOR-006](../../sdd/spec/operators.md#req-operator-006-capability-authenticated-webhook-activity), [REQ-OPERATOR-029](../../sdd/spec/operators.md#req-operator-029-capability-authenticated-webhook-edge) | Queue one activity and issue read authority once. |
| GET | `/operator-webhook/v1/activities/:activityId/status` | Activity read bearer capability | [REQ-OPERATOR-029](../../sdd/spec/operators.md#req-operator-029-capability-authenticated-webhook-edge), [REQ-OPERATOR-031](../../sdd/spec/operators.md#req-operator-031-non-consuming-webhook-observation) | Read bounded status and generation without consumption. |
| POST | `/operator-webhook/v1/activities/:activityId/continue` | Activity read bearer capability, JSON `{ "generation": 1 }` | [REQ-OPERATOR-053](../../sdd/spec/operators.md#req-operator-053-enterprise-pr-boundary-review-handoff) | Claim one observed waiting generation for a fenced resume. |
| POST | `/operator-webhook/v1/activities/:activityId/result` | Activity read bearer capability | [REQ-OPERATOR-006](../../sdd/spec/operators.md#req-operator-006-capability-authenticated-webhook-activity), [REQ-OPERATOR-029](../../sdd/spec/operators.md#req-operator-029-capability-authenticated-webhook-edge), [REQ-OPERATOR-031](../../sdd/spec/operators.md#req-operator-031-non-consuming-webhook-observation), [REQ-OPERATOR-053](../../sdd/spec/operators.md#req-operator-053-enterprise-pr-boundary-review-handoff) AC7 | Consume on the first terminal redemption; the same read authority can reread identical retained evidence within its original lifetime. |

### GitHub release submissions

After approval or requested changes, the original creator can `POST /api/operator-activities/installations/:installationId/submission/github` with **Use**, **Create private**, a current GitHub connection and CSRF protection. Both actions take `releaseId`, `revision`, `controlsRevision` and `submissionRevision` from the current submission. [REQ-OPERATOR-236](../../sdd/spec/operators.md#req-operator-236-private-creator-submission) <!-- @impl: src/routes/operator-activities.ts::githubSubmissionBody --> <!-- @impl: src/routes/operator-activities.ts::app -->

- `action: "check"` returns `200` with `{candidate}` containing the verified release details and `fingerprint`, or `{candidate: null}` if the release is unchanged.
- `action: "submit"` also requires the preview’s `fingerprint` and a `description`. Codeflare verifies the newest build again and returns `201` with `{revision: 1}` for a separate pending review. <!-- @impl: src/operators/registry.ts::githubSubmission -->

`404` means the submission is unavailable to this creator or its source is ineligible. A stale selection, pending review, missing connection or failed GitHub verification returns `409`. Resolve the conflict, refresh status and check again before submitting.

### Browser activity endpoint details

Owner summaries and details may include `cleanupEvidence`: `not-started`, `assessment-aborted`, `owned-session-stopped` or `shared-flue-no-release-ack`. The last explains an `unknown` cleanup status. None proves SDK release. A released detail requires `sdkCleanupReleased: true`.

[Dispatcher diagnostic records](operators.md#retained-dispatcher-causal-evidence) may carry `childFailure: {reason, status, durationMs}` on the failed event and its corresponding first or current diagnosis. Treat `reason` as a bounded Operator report, not a provider verdict. For collection stages `durationMs: null` means untimed, not zero. Linked operations describe the individual attempt; a verified archive does not prove complete coverage.

Each `submission` identifies one send: session generation, increasing microsecond order and a random UUID, joined by periods. The order prevents stale issuance; it never sets credential lifetime. Orders more than a minute ahead of the server are invalid. Identical prompts need different submissions. A cancellation does not authorize an older request.

`scope` limits `through` (install, configure, enable or test), `inference`, `repositories`, `writeRepositories`, `httpHosts` and `portalTools`. `scope.githubSource` selects the GitHub package repository without granting runtime access. The parent intersects optional inference with private limits. A package requiring unavailable inference cannot install.

Browser activity routes support Enterprise Access and the onboarding deployment’s signed GitHub session. Onboarding permits only Dispatcher, an approved active account and individual grants. SaaS and default deployments have no Operator routes. Missing bindings return `503`; a missing human credential returns `401`, while a failed current-human check returns `403`; POST without the CSRF header returns `403`. Activity-bound routes return `404` for invalid, absent or other-owner Activity IDs. <!-- @impl: src/routes/operator-activities.ts::app -->

Private raw discovery/export uses exactly one scope: `kind=observation&observationId=<id>` or `kind=activity&activityId=<id>&generation=<positive-integer>`. Both accept one optional 64-hex locator `cursor`; export also requires `captureId` from the selected page. Unknown, duplicate or incompatible fields are rejected. The server derives the owner from current verified authentication, never caller-supplied ownership or role. Registry observation reads need no Activity; Activity reads retain original generation, installation, release and logging-policy bindings. [REQ-OPERATOR-091](../../sdd/spec/operators.md#req-operator-091-protected-raw-logging-transport-and-delivery) <!-- @impl: src/routes/operator-activities.ts::handleOwnerRawRead --> <!-- @impl: src/operators/raw-capture-read.ts::requireOwnerRawReader --> <!-- @impl: src/operators/registry.ts::readOwnerRawCaptures --> <!-- @impl: src/operators/activity.ts::readOwnerRawCaptures -->

Discovery returns `{status, bindings, cursor}` for one authenticated page of up to 100 locators, not an archive-completeness certificate. The returned `cursor` continues to the next page. Export must reuse the cursor used to request the selected page, omitted for the first page, together with its `captureId`; passing the returned continuation instead selects the next page. [REQ-OPERATOR-091](../../sdd/spec/operators.md#req-operator-091-protected-raw-logging-transport-and-delivery) <!-- @impl: src/operators/raw-capture-read.ts::readOwnerRawCapturePage --> <!-- @impl: src/operators/raw-capture-storage.ts::discoverRawCaptures -->

Private export returns `application/x-ndjson`: ordered `{type:"record",stage,value}` frames followed by `{type:"complete",receipt}` only after full verification and final authorization. HTTP success or EOF alone does not establish completeness. Missing or corrupt archives fail preflight; interruption or lost authority after streaming begins omits completion and fails the stream. Reads reuse existing encryption and incremental per-batch processing, not whole-archive collection. All responses are non-cacheable. This read grants no execution, renewal, recovery, cancellation or collection authority; bounded public diagnostic exports remain separate. [REQ-OPERATOR-091](../../sdd/spec/operators.md#req-operator-091-protected-raw-logging-transport-and-delivery) <!-- @impl: src/operators/raw-capture-storage.ts::exportRawCapture --> <!-- @impl: src/index.ts::app -->

<a id="personal-catalog-updates"></a>
**[Personal Catalog updates](../../sdd/spec/operators.md#req-operator-248-personal-catalog-updates) (REQ-OPERATOR-248 AC1–5).** `GET /api/operator-activities/catalog?updates=1` accepts only an optional `cursor`. It lists the latest eligible update per personal Catalog copy. Ordinary Catalog and installation lists include `updateCount` when positive across all pages, regardless of search. The target release and installed row carry `update: {releaseId, version, fromReleaseId, fromPublicationRevision}`. <!-- @impl: src/operators/registry.ts::listPublishedReleases --> <!-- @impl: src/routes/operator-activities.ts::app -->

For a reviewed update, set `replace.id` and `replace.revision` from the installed copy. Add `replace.updateFrom: {releaseId, publicationRevision}` using `fromReleaseId` and `fromPublicationRevision`, respectively. The server rechecks both publications and the latest eligible target. Success also returns the saved `operatorId` and `releaseId`. **Update All** sends one reviewed request per copy. On a duplicate or stale command (`409`) or an unconfirmed response, refresh and check each copy. Never replay the change automatically. <!-- @impl: src/operators/registry.ts::createPersonalInstallation --> <!-- @impl: web-ui/src/api/operator-management.ts::updateCatalogRelease -->

`GET /api/operator-activities/installations` accepts no query or a single `cursor` or `focus` installation ID matching `[A-Za-z0-9_-]{1,128}`. Combining selectors, repeating a key, supplying a malformed ID or using an unknown key returns `400`. A missing or unauthorized cursor target returns `404`.

The first page and `cursor` pages return `{items, cursor}` with up to five authorized installations ordered by installation ID across operators. When more remain, `cursor` identifies the last returned installation. After Catalog activation, use `focus` alone to retrieve the eligible owner’s exact Catalog copy even outside the first page. It returns one item and `cursor: null`, or `404` if the copy is unavailable. [REQ-OPERATOR-226](../../sdd/spec/operators.md#req-operator-226-installed-role-and-activation-projection)

Invocation-only visibility is allowed. Shared management requires eligibility and grants, except platform administrators retain shared management visibility. Administration does not confer invocation or access to another owner’s private copy. Responses use `Cache-Control: no-store`. [REQ-OPERATOR-086](../../sdd/spec/operators.md#req-operator-086-dropdown-runs-and-installed-workspace)

Each item contains `id`, `operatorId`, `name`, `installationName`, `revision`, `enabled`, `approved`, nullable `version`, verified `profile` (`conductor` or `dispatcher`), `canInvoke`, `canManage`, advisory `canActivateAutomaticRuns`, nullable `guidedMode`, `repository`, `automaticRuns`, `repetitionIntervalSeconds` and `application`, plus `automaticRunStatus` (`active`, `expired`, `inactive`, or `unconfirmed`). Permission flags are not readiness. Supported scheduling remains inspectable while disabled; manual launch still requires current execution readiness and invocation authority. Unsupported/stale selections do not acquire support from another release. Private configuration, grants and credentials are omitted. Candidate qualification remains pending. <!-- @impl: src/routes/operator-activities.ts::app -->

`POST /api/operator-activities/packages` returns `400` for invalid input, `404` for unavailable access and `409` for stale policy, duplicates or capability conflicts.

For personal mutations the server derives the owner from the verified account. `expectedName` is the current exact `installationName`, not the package title. Missing or foreign copies return `404`; stale names or revisions return `409`. Private import and rename labels are trimmed, nonblank, at most 256 characters and free of control characters. Omitting the import name uses the package name. A duplicate name or package does not overwrite a copy. Only a creator eligible to inspect a private submission receives `submissionStatus` (`draft`, `pending`, `changes` or `approved`). Catalog copies do not inherit that status.

<a id="shared-installation-visibility"></a>
**Shared installation visibility.** Both POSTs require a verified human session and `X-Requested-With: XMLHttpRequest` (`403` on CSRF failure). Send only the listed JSON fields. The server derives the caller and checks the current controls revision. Invalid JSON or fields return `400`; missing, personal or unauthorized targets return `404`. After a conflict or uncertain reply, refresh and check the saved state. Never replay the write. <!-- @impl: src/routes/operator-activities.ts::requireMutationCsrf --> <!-- @impl: src/routes/operator-management.ts::requireMutationCsrf -->

For `dismiss` (4 KiB maximum), put the shared row’s `id` in the path. Send its `revision` (positive safe integer), its exact `installationName` as `expectedName` (1–256 characters) and explicit confirmation. Managers with **Manage shared** and the Operator assignment need no **Use** grant. The server applies the preference before pagination. It survives reloads without changing shared settings, permissions, schedules or history. <!-- @impl: src/operators/registry.ts::dismissSharedInstallation --> <!-- @impl: src/operators/registry.ts::listManagementInstallationPage -->

For `persistence` (64 KiB maximum), read `GET /api/operator-management/operators/:operatorId`. Use `operator.revision` as `operatorRevision` and the selected installation’s `revision`. Both are positive safe integers. Send the saved `persistenceRevision` (`0` if absent) and the desired boolean `persistent` (default `false`). Success increments only `persistenceRevision` by one. Enablement, publication, schedules and consent stay unchanged. <!-- @impl: src/operators/registry.ts::getManagementInstallations --> <!-- @impl: src/operators/registry.ts::setSharedPersistence -->

The installation list shows `persistent: true` only for an enabled, persistent shared configuration and a currently eligible assigned runner. This overrides earlier dismissals and blocks new ones, even from a stale client. Management alone does not impose the restriction. Turning persistence off restores prior dismissals. <!-- @impl: src/routes/operator-activities.ts::app --> <!-- @impl: src/operators/registry.ts::dismissSharedInstallation -->

The Installed profile identifies role help, never name matching. `canActivateAutomaticRuns` indicates eligibility for a supported saved schedule, not administrator status, a live session or an armed timer. It requires Schedule, invocation rights and automation allowed by policy. A personal copy must be enabled and belong to the caller with Use; no administrator role is required. Shared activation requires a platform administrator and can show eligibility before enablement. Listing neither registers nor renews scheduling ([REQ-OPERATOR-226](../../sdd/spec/operators.md#req-operator-226-installed-role-and-activation-projection)). <!-- @impl: src/routes/operator-activities.ts::app -->

`GET /api/operator-activities/installations/:installationId/preview` returns `{ name, description, version, inputSchema, application, guidedAssessment, guidedMode }` and the current installation `revision` for every shared and personal review. A single validated target at `application.githubWriteRepositoriesPath` yields `configuredRepository`; no other configuration is projected. An invalid or missing declared target returns `409`. My Operators lists `origin`, `requestedCapabilities` and any `restriction`, not personal settings or an owner key. Private settings use the verified principal, never a request-supplied identity or ACL. `application` may be null. `guidedAssessment: false` and `guidedMode: null` are compatibility values, not input-support verdicts; use the declared input schema. <!-- @impl: src/routes/operator-activities.ts::guidedPreview --> <!-- @impl: src/routes/operator-activities.ts::app.get('/installations/:installationId/preview', -->

The read requires a current enabled/approved selection and invocation authority, not management visibility alone. A malformed installation ID, unavailable execution selection, or missing invocation grant returns `404`. Malformed pinned manifest content can instead surface as a validation error. Preview never prepares or starts an Activity. [REQ-OPERATOR-209](../../sdd/spec/operators.md#req-operator-209-installed-schema-and-scheduling-safeguards) AC1. [REQ-OPERATOR-086](../../sdd/spec/operators.md#req-operator-086-dropdown-runs-and-installed-workspace) <!-- @impl: src/routes/operator-activities.ts::app.get('/installations/:installationId/preview', --> <!-- @impl: src/operators/distribution.ts::parsePinnedOperatorManifest -->

Browser preparation sends `{installationId, invocation, revision}` with the exact revision reviewed. Omit the duplicate optional repository field rather than copying the displayed value into the invocation. Legacy shared API callers may omit `revision`; personal manual preparation always requires it. A changed revision requires a fresh review. A top-level `sourceSession` is rejected. No source Host, session catalog or workspace is required. [REQ-OPERATOR-058](../../sdd/spec/operators.md#req-operator-058-guided-dispatcher-invocation), [REQ-OPERATOR-244](../../sdd/spec/operators.md#req-operator-244-saved-repository-review) <!-- @impl: src/routes/operator-activities.ts::app -->

- `POST /api/operator-activities` accepts bounded JSON `{ operatorId, invocation }`. A `201` response is `{ activityId, startCapability, startExpiresAt }`; activity identity, registration revision, policy, artifact, and authority are server-selected. [REQ-OPERATOR-018](../../sdd/spec/operators.md#req-operator-018-request-attached-operator-orchestration)
- `GET /api/operator-activities` returns `{ items }` with at most 100 owner-scoped, secret-free summaries. `?limit=5` returns `{ items, nextCursor, workingCount, unreadCount, latestSequence }` for five entries. [REQ-OPERATOR-027](../../sdd/spec/operators.md#req-operator-027-owned-activity-user-surface)

The display index retains at most 20 browsable rows per operator and 100 per owner. Pass `after=<nextCursor>` for five older rows or omit `after` for the newest entries; an evicted or foreign cursor returns `409 HISTORY_CHANGED`. `workingCount` covers persisted working activities beyond the display index; pending boundary preparations without a persisted summary contribute only while visible. `unreadCount` counts newly admitted summaries since the owner's last acknowledged `latestSequence`, independently of working state. [REQ-OPERATOR-027](../../sdd/spec/operators.md#req-operator-027-owned-activity-user-surface), [REQ-OPERATOR-059](../../sdd/spec/operators.md#req-operator-059-new-activity-observation)

- `POST /api/operator-activities/read` accepts `{ through: latestSequence }` under owner authentication and CSRF; success returns `200 { unreadCount }`. [REQ-OPERATOR-059](../../sdd/spec/operators.md#req-operator-059-new-activity-observation)

Opening the dropdown acknowledges only admissions through that observed sequence; newer admissions remain unread. This never collects results or changes execution. [REQ-OPERATOR-059](../../sdd/spec/operators.md#req-operator-059-new-activity-observation)
- `GET /api/operator-activities/:activityId` returns bounded execution, cleanup, collection, checkpoint, and result state without credentials. [REQ-OPERATOR-027](../../sdd/spec/operators.md#req-operator-027-owned-activity-user-surface), [REQ-OPERATOR-057](../../sdd/spec/operators.md#req-operator-057-readable-owned-activity-results)
- `POST /api/operator-activities/:activityId/start` accepts `{ capability }`. One winning admission returns the queued outcome and schedules one request-attached drive; rejected or repeated starts return `409` with the durable reason and schedule nothing. [REQ-OPERATOR-016](../../sdd/spec/operators.md#req-operator-016-durable-activity-admission-and-cleanup), [REQ-OPERATOR-018](../../sdd/spec/operators.md#req-operator-018-request-attached-operator-orchestration)
- `POST /api/operator-activities/:activityId/continue` accepts no body. For exact owner-scoped durable `waiting` work with a checkpoint, it returns `202 { ok: true, phase: "queued" }` and schedules one generation-fenced request-attached drive. Other states return `409 CONTINUATION_NOT_READY`. [REQ-OPERATOR-017](../../sdd/spec/operators.md#req-operator-017-durable-drive-generations), [REQ-OPERATOR-027](../../sdd/spec/operators.md#req-operator-027-owned-activity-user-surface)
- `POST /api/operator-activities/:activityId/cancel` returns current bounded detail after fencing. Rejection returns `409` with the durable reason; success does not claim that compute cleanup has completed. [REQ-OPERATOR-016](../../sdd/spec/operators.md#req-operator-016-durable-activity-admission-and-cleanup), [REQ-OPERATOR-027](../../sdd/spec/operators.md#req-operator-027-owned-activity-user-surface)
- `GET /api/operator-activities/:activityId/result` returns owned local detail. It does not collect a result or reconstruct retired write receipts.

Both owner GETs are passive with respect to execution. Detail can refresh the owner’s existing summary. It cannot start or resume an assessment. See [REQ-OPERATOR-227](../../sdd/spec/operators.md#req-operator-227-owned-activity-detail-and-result-reads).
- `POST /api/operator-activities/:activityId/result` marks a completed or failed browser result collected. Other drive states return `409 RESULT_NOT_READY`. The route checks owner scope before calling the collector. <!-- @impl: src/routes/operator-activities.ts::app.post('/:activityId/result', --> <!-- @impl: src/operators/activity.ts::collectBrowserResult -->

Only the original Activity continuation may retry an uncertain keyed admission, resume the same read or commit the validated Dispatcher report. See [REQ-OPERATOR-106](../../sdd/spec/operators.md#req-operator-106-dispatcher-observation-recovery) and [REQ-OPERATOR-098](../../sdd/spec/operators.md#req-operator-098-automatic-owned-dispatcher-result-collection).

#### Dispatcher lifecycle diagnostics

`GET /api/operator-activities/:activityId/diagnostics` accepts no query parameters or SQL. It returns `version: 1`, `activityId`, `capturedAt`, `consistency`, `parent` and `sdk`, with `Cache-Control: no-store`. Other-owner/absent IDs remain404; an owned request with selection parameters returns400. The server method is `OperatorActivity.getDispatcherDiagnostics(ownerKey)`.

`parent` reports stored admission/drive/lease status, original generation and deadline, phase index, receipt and result/checkpoint presence, journal counters, and opaque submission/delivery digests.

`parent.operations` scans at most 1,024 metadata entries and returns at most eight highest logical ordinals. `scan` distinguishes `complete`, `bounded` and `unavailable`; `omittedEntries` indicates a truncated selection. Never infer completeness from a count alone. The fixed v1 envelope remains bounded to 64 KiB with a ten-second response-wait budget. `changed-binding` invalidates the operation selection.

The v1 `sdk` section reports `unavailable` with a closed reason (`unbound` before admission, `unsupported-storage` for the shared runtime). Neither version reads private SDK storage, initializes an agent, fetches a transcript or reconstructs retired runs. Use v2 for the current assessment, failure and delivery evidence.

#### Retained causal diagnostics version2 <!-- @impl: src/routes/operator-activities.ts::handleDiagnosticsV2 --> <!-- @impl: src/operators/dispatcher-diagnostics-read.ts::readActivityDiagnostics -->

Start with **Diagnostics** on the owned Activity. These are passive reads of parent evidence, not the ordinary result route. See [the failure timeline](../../sdd/spec/operators.md#req-operator-231-passive-dispatcher-failure-timeline).

All four version2 routes return `Cache-Control: no-store`, including errors, and require the same verified human and exact owner checks. Only history/export accept one optional `cursor`; summary/detail reject selectors. Missing/other-owner IDs remain404 before selector errors. Invalid selectors/cursors return400, changed original binding or expired retention epoch409, and unavailable reads/sealing503. Existing `ENCRYPTION_KEY` seals cursors with owner/Activity AAD; absent/invalid keys fail closed without a plaintext fallback, new secret or GET write. No SQL, caller-selected tables, body selectors or executable probes are accepted. See [route validation](../../src/routes/operator-activities.ts) and [cursor sealing](../../src/operators/dispatcher-diagnostics-read.ts).

Every response carries the Activity, snapshot time, original generation, artifact/input binding, `highWater`, `health`, `retention` and `consistency: "stable-binding"`. `highWater.operations` is the next journal ordinal. Unknown counts are null. The host persistence label covers observed metadata only, not unobserved Flue work.

`diagnosis` separates `firstFailure` (including `previousSuccess` where known), `missingHandoff`, `lastHandoff`, `stages`, `settlement`, `collection`, `cleanup`, `unresolvedCount`, `unresolvedEffects`, the current fence and `nextCheck`. The receipt is bound by opaque instance, request and submission digests. A later unrelated attempt is not recovery. An exact settlement can coexist with refused collection. A failed read is not a failed settlement. `platform` is a matched actor/outcome or an explicit attribution gap. No platform access is granted.

A parent-refused source GET can include a closed `cause` on `diagnosis.firstFailure`, the originating `effect` event and the operation record. Fields: `service` (`github` or `http`), `publicCode` (`source-transport`, `source-incomplete` or `source-secret`), `transportStatus` (parent `422`), `operationId` (opaque `o-…` record ID), `timestamp` (epoch milliseconds at refusal) and `durationMs` (elapsed from fetch start through refusal). `failedId` can link directly to the operation when optional events are absent. `completed` means the journal retained the response, not that the source read succeeded. No URL, child message or upstream body is exposed. <!-- @impl: src/operators/dispatcher-diagnostics-wire.ts::sourceFailureSchema --> <!-- @impl: src/operators/activity.ts::dispatcherOperation -->

An interrupted assessment observation leaves `settlement: pending`, a `settlement` gap in `missingHandoff` and, absent an earlier cause or fence, `code: continuation-not-ready`. Only another observation of that receipt closes this gap. It does not create a failed attempt. Reconciliation of a write marks only its original operation recovered. Inspect `unresolvedEffects` for current journal holds. <!-- @impl: src/operators/dispatcher-diagnostics-read.ts::readActivityDiagnostics -->

`capture` and `health` cover bounded metadata. `rawCapture` separately reports disabled, unavailable, pending, unacknowledged, missing or verified protected capture. Counts apply to observed captures, never assumed archive totals. A measured `missing: 0` means no staging loss was recorded. Missing counters remain `null`. Logging OFF does not suppress essential failure and operation state.

History and export order retained events by persistence sequence, then operations by storage key (`sourceOrder: "diagnostic-sequence-then-operation-storage-key"`). `o-<generation>-<operationDigest>` identifies one operation, not a provider ID. Neither order nor timestamp proximity proves a causal link. The authenticated encrypted cursor fixes the owner, Activity, original binding, high-water marks, epoch and position. Each request has a ten-second wait, 32-record ceiling and 65,536-byte UTF-8 response limit.

Follow every returned cursor to exhaust retained metadata. `pageStatus:'complete'` does not erase `retainedStatus:'loss'`, missing legacy capture or SDK import gaps. Export adds deterministic `snapshotDigest` and `partDigest`; one part is not a whole export. The browser [download](../../web-ui/src/components/OperatorActivityDiagnostics.tsx) combines validated parts, retaining loss and record-level metadata but not the summary-only capability manifest or source provenance. See [REQ-OPERATOR-083](../../sdd/spec/operators.md#req-operator-083-retained-diagnostic-readback) AC7. <!-- @impl: web-ui/src/components/OperatorActivityDiagnostics.tsx::exportMetadata --> Each byte-limited page makes progress for every valid retained record; see [paging and export](../../src/operators/dispatcher-diagnostics-read.ts).

Parent operation records distinguish `host-inference`, `source-read`, `source-mutation` and `unknown`. A `not-sent` disposition is not a provider reply. A claimed send with no committed outcome stays unresolved. `journal-unaccounted` identifies refused collection, not a provider failure. When available, `diagnosis.journal` gives a closed accounting gate and observed unresolved counts. Never replay an effect to fill a gap.

Detail addresses only closed event or generation-qualified operation identities returned by the API, with their available bounded capsule. Error values contain closed kinds/codes, bounded fingerprints and loss flags, not arbitrary exception text. Optional `error.transportStatus` is an integer300–599; `error.transportReason` and `error.transportDisposition` use the [closed protected-refusal vocabulary](operators.md#closed-protected-refusals). Validated producer reports carry those same names as flat fields; retained owner history/detail/export preserve them through reconstruction without creating a new stream or API version. Transport-only evidence uses kind `other`; absent fingerprints remain unavailable. <!-- @impl: src/operators/dispatcher-diagnostics-wire.ts::captureError -->

Optional parent-observed `error.admissionType` is limited to the pinned SDK public type allowlist; arbitrary error messages/details/meta and unknown types are omitted. It is evidence, not retry authority. <!-- @impl: src/operators/dispatcher-diagnostics-wire.ts::captureError -->

Missing metadata is an evidence gap, not effect proof, retry permission or permanent revocation; logging OFF suppresses optional detail. Source links require verified public immutable mappings; patch-boundary mappings are labelled separately from originating stack frames. Prompts, response/cache bodies, tool/state/output bodies, private SDK identities, credentials and signed URLs are excluded. These GETs never initialize/recover a child, migrate a journal, refresh authority, collect results or retry effects. See [detail projection](../../src/operators/dispatcher-diagnostics-read.ts), [source mapping validation](../../src/operators/dispatcher-diagnostics-wire.ts) and the [immutable SDK source/provenance ownership boundary](operators.md#source-owned-sdk-observations).

<a id="retired-dispatcher-receipt-pages"></a>
<a id="legacy-renovate-route-compatibility"></a>
#### Schedule activation

`POST /api/operator-activities/automatic/activation` accepts a strict JSON object with these required fields: <!-- @impl: src/routes/operator-activities.ts::applicationActivationBody -->

- `installationId`: a JSON string matching `^[A-Za-z0-9_-]{1,128}$` (1–128 ASCII letters, digits, underscores or hyphens).
- `revision`: a JSON number that is a positive safe integer (`1` through `9007199254740991`), matching the current saved installation revision; a numeric string is not accepted.

Only for a [scheduled Catalog reviewer](#delegated-catalog-review), also send `catalogReview: true`. This explicit consent is required for that capability and forbidden on other schedules. It is not a role or an authority token. Deactivation still accepts only `installationId` and `revision`.

Use the deployment's normal Enterprise Access or onboarding GitHub sign-in and existing same-origin browser API transport. The [browser client](../../web-ui/src/api/operator-activities.ts) (`activateApplicationRuns`) uses `credentials: 'same-origin'`; its [transport](../../web-ui/src/api/fetch-helper.ts) sends `Content-Type: application/json` and `X-Requested-With: XMLHttpRequest`. This route requires that exact CSRF header value; it is a fixed transport marker, not a token to acquire. It does not authenticate or authorize the caller. <!-- @impl: src/routes/operator-activities.ts::requireMutationCsrf --> <!-- @impl: web-ui/src/api/operator-activities.ts::activateApplicationRuns -->

An email header alone is insufficient. Do not spoof identity/role headers or put credentials in the JSON body. See [Identity & Access](authentication.md#human-access-claims-for-the-operator-interface) and [the authentication source](../../src/lib/access.ts) (`requireOperatorHumanContext`, `authenticateRequest`, `operatorAccessSessionCurrent`) for sign-in and session checks. <!-- @impl: src/lib/access.ts::requireOperatorHumanContext -->

Saving configuration, approving a release and enabling an installation never arm a timer. The activation POST is explicit scheduling consent. It independently checks Schedule, invocation, automation policy, the enabled installation’s exact revision, approved release and a declared schedule with automatic runs enabled and a valid interval. Personal activation requires the owner with Use; shared activation requires a platform administrator. Neither administration nor management grants invocation.

The [handler](../../src/routes/operator-activities.ts) verifies the current human session. Enterprise delegation uses observed Access memberships and routing groups. Onboarding rechecks the [signed GitHub session](../../src/lib/operator-identity.ts) and uses empty membership and routing lists. The Registry receives this authority, not caller-supplied delegation. The [schedule owner](../../src/operators/application-schedule.ts) protects it for the original credential lifetime. No running workspace Host, source-session generation or separate consent API is required. <!-- @impl: src/operators/application-schedule.ts::activateApplicationSchedule -->

Successful registration returns HTTP `202` with `{activatedAt}`, where `activatedAt` is a JSON string containing the UTC ISO 8601 timestamp produced by `Date.toISOString()`. Registration does not execute application work or prove that a timer fired, an Activity completed or a result was collected. Source implementation is not deployed or hosted acceptance evidence. The former `/renovate/activation` route is not registered.

There is no owner publication endpoint. Only an authorized application decision consuming a confirmed answer can request a scoped repository mutation.

<a id="application-workflow-control"></a>
#### Dispatcher capabilities

The [TypeScript declarations](../../scripts/operator-package/dispatcher.ts) describe the host-provided `./codeflare-dispatcher-v1.js` module. This is a private application API, not a browser endpoint. Example for an application with a `fetch` request and a matching output schema:

```ts
import { application } from './codeflare-dispatcher-v1.js';

export default application({
  async plan(step, api) {
    const { envelope } = await api.source('current', 'https://example.org/status.json');
    return { kind: 'complete', checkpoint: null, result: { status: envelope.status } };
  },
});
```

A package can request up to five distinct capabilities. The parent intersects those requests with the current release, operator and installation restrictions, controls, verified caller and available connections. An unavailable or revoked grant stops the operation, including access to cached replies. The owner is the initiating human, not the package author. A package receives no credentials, direct network, filesystem, SDK session, R2 bucket or public callback. It cannot provide an owner, change an existing deadline or select an inference provider.

| Application call | Result, authorization and limits |
| --- | --- |
| `application({ plan, tool?, recovery? })` | A fresh isolate for each step. `plan` receives `prepare` or `settled` and returns `complete` or `dispatch`. A named `tool` receives only its context, validated arguments and GET access. Recovery is a pure proposal without a binding. A checkpoint is JSON, not a grant. |
| `application.schedule` in the manifest | Configuration pointers select a boolean and a positive safe integer interval in seconds. Saving does not arm a timer. Explicit activation needs current schedule authority. Manual and due runs use the same approval, configuration and entry; disabling or losing authority prevents new work. |
| `api.source(id, url)` | `fetch` permits a parent-controlled HTTPS GET. Returns `{operationId,response,envelope}`; check the **remote** status. `envelope` carries the canonical URL, status, selected headers and text. No custom credentials, ports or automatic redirects. Strict egress and ordinary deliberate exemptions apply; an exemption never grants a platform credential, private destination, R2 or portal access. |
| `api.source(id, url, 'POST' or 'PUT', text)` | Only after an answered settlement, through the authenticated GitHub API and the saved repository selector. Use `initialData.settings.githubApiOrigin`. No query string for writes. Reads support repository and public actor paths. `api.publisher(id,{id,login,type})` returns a boolean comparing an actor with the connected GitHub identity, never the owner's profile. |
| `dispatch` decision | Requires `inference`. Codeflare runs a separate shared Flue assessment with the owner’s effective default at admission. Tools cannot call inference or write. `answered` is a proposal, not proof. `failed` is not a negative decision. |
| `api.mcp(id, portal, tool, args)` | Requires `fetch`, the exact `mcp:portal:tool` capability at every scope and the owner’s active connection. Always a write after an answered settlement. The parent sends one JSON-RPC `tools/call` to the configured stateless portal and returns its successful JSON `result` with `content`. |
| MCP restrictions | No arbitrary RPC, Code Mode, session IDs, stream negotiation by the child or raw portal URL. |
| `api.storageRead(id, key)` | Application only. Requires `storage` and the applicable private or curated R2 permission, not `fetch`. Returns UTF-8 text, including an empty string, or `null` for a missing object. Use a new ID to read a later version. |
| `api.storageWrite(id, key, text)` | Same scope, only after an answered settlement. Replaces one object and resolves without a value on confirmed success. A lost acknowledgement holds the write; no automatic retry or HTTP receipt resolution. |
| `api.state.read(keys)` and `api.state.compareExchange(expected,writes)` | Use the admitted installation, not general storage access. Compare/exchange returns `committed` or `conflict`. At most 64 distinct keys, each 1–1,024 UTF-8 bytes; 64 KiB per value or projection, 1 MiB per batch. |
| `api.state.coordination({key,version})` and `api.state.release({key,version})` | Only explicit coordination is shared. `coordination` returns a fenced no-write proof or `null`. `release` requests a new vacancy version; it is not a claim. |
| `api.receipt(id)`, `api.requireCapacity(id,n)` | For recorded HTTP sources, read the current generation, request and response digests, phase and actual operation counts. The capacity check throws `CapacityExceeded` if fewer than `n` slots remain; it does not reserve them. The Activity is authoritative. |
| `api.evidence(id,generation)`, `api.retainedSource(id,reference)` | Verify the completed GET's archived bytes against the original receipt. Use the evidence ID returned by the host, not a tool-local ID. Failure never triggers another fetch. |
| `api.resolve(writeId, laterReadIds)` | Only after the application has verified the exact external result. The parent checks the original unknown HTTP mutation and later successful reads on this delivery. Returns a resolution acknowledgement, not an invented HTTP response. No write replay. |
| Diagnostics | Inspect an owned run in Runs. Operation counts, failure stage and protected evidence are parent records. An application returns a schema-valid report, not a diagnostic stream. Reading diagnostics never advances a run or retries work. |

**Recovery.** A new run can use a changed inference default; recovery cannot change an admitted model. A missing, changed or revoked MCP connection cannot retrieve an earlier result. A lost or ambiguous MCP result holds the effect; there is no generic MCP readback or resend.

Use a stable 1–128 character operation ID (ASCII letters, digits, `_`, `-`) for the same immutable arguments. A completed call can return its recorded result. A changed request conflicts. `TransportDenied` carries the status and, when available, a closed reason and disposition. Do not infer success from a transport status or retry a mutation because a service was unavailable. On `UnknownEffect`, stop writing. Use only supported readback for the original HTTP request; otherwise leave the run held. If a state acknowledgement is lost, reread the version before deciding whether work remains. A new installation, generation or ID is not a recovery mechanism.

**Default budgets.** 1,024 charged operations including model sends; 1 MiB each for non-inference requests, non-source responses, source responses, inference bodies and assessment data, independently configurable. Source URL and request text default to 16,384 and 262,144 UTF-16 units. Source timeout defaults to 30 seconds or the remaining deadline, whichever is shorter. Resolution accepts up to 128 readbacks by default. Use the admitted settings, not these defaults, to size a job. Platform and provider limits still apply.

#### Application workflow control (integration contract; not a live-availability claim)

[REQ-OPERATOR-048](../../sdd/spec/operators.md#req-operator-048-dispatcher-execution), [REQ-OPERATOR-061](../../sdd/spec/operators.md#req-operator-061-authorized-application-triggers-and-coordination) and [REQ-OPERATOR-062](../../sdd/spec/operators.md#req-operator-062-repository-only-dispatcher-transport). <!-- @impl: src/operators/activity.ts::#applicationDecision --> <!-- @impl: src/operators/activity.ts::#applicationState --> <!-- @impl: src/operators/registry.ts::applyApplicationState --> <!-- @impl: src/operators/registry.ts::applyApplicationExecution -->

Dispatcher applications declare `manifest.application = { controlVersion: 1, configurationSchema?, githubWriteRepositoriesPath?, schedule?: { enabledPath, intervalSecondsPath }, recovery?: { label, description, prefix } }`. The schedule and write-repository fields are configuration pointers. The write selector must resolve a repository name or array; omitting it denies GitHub mutations. Root renders existing simple fields and enforces generic shape/bounds; the application interprets domain configuration. Manual and timer intake pass the same immutable configuration/input. Save/enable/activation and human authority remain separate gates. <!-- @impl: src/operators/application-configuration.ts::applicationSetting --> <!-- @impl: src/operators/application-configuration.ts::applicationSchedule --> <!-- @impl: src/operators/application-schedule.ts::activateApplicationSchedule --> <!-- @test: src/__tests__/operators/application-schedule.test.ts (configured defaults alone never arm a timer; OFF still permits the same manual prepare/start/run) -->

A fresh private Worker receives a JSON `POST` to `/step`. This is not a public HTTP route. Its only binding is `OPERATOR`. Application invocations receive `initialData` with the Activity ID, generation, original input, configuration, run pins and deadline, approved GitHub API origin and byte allowances. The application never receives an SDK receipt or a credential.

```ts
// Incoming step, shown as alternatives
{ kind: 'prepare', initialData, checkpoint: null }
{ kind: 'tool', name, args: {} /* or { query: string } */, context }
{ kind: 'settled', initialData, checkpoint, settlement, evidence: [{ operationId, taskId }] }

// A settled step has one of these outcomes
{ status: 'answered', assessment: { /* application proposal */ } }
{ status: 'failed', reason: 'model_error' | 'faulted' }

// Response from prepare or settled
{ kind: 'dispatch', checkpoint, message, instructions, tools: [{ name, description, input?: 'query' }], context }
{ kind: 'complete', checkpoint, result }
```

`message` and `instructions` are nonblank strings. Without `input`, a tool takes no arguments. Only `input: 'query'` admits one nonempty string, which the application must validate as untrusted data before I/O. Tools return JSON, are read-only and cannot choose a model or submit another message. `finish` is reserved. The answer is a proposal, never proof that an external operation happened. Use the evidence references to check the original reads. A definite failure has no proposal and permits no publication. A claim stays held until the consuming decision commits.

A private decision may return HTTP 409 for a still-unknown write. Only a single matching unknown mutation on this answered delivery can keep the existing wake for readback. The journal denies new writes until resolution; missing or unrelated operations cannot be repaired this way. The original authority, expiry and capacity are unchanged.

The Activity saves the original intent before dispatch and the confirmed outcome before the next decision. If the acknowledgement is lost, only the identical dispatch is eligible. A read interruption resumes the read, not the dispatch. Missing, foreign, contradictory, interrupted or aborted evidence blocks completion. The Activity collects a schema-valid report once all outcomes and operations are accounted for. A definite failure anywhere sets owner attention. Empty work needs no assessment.

`assessmentBytes` bounds each checkpoint, result and assessment payload. The total decision must fit that allowance plus 64 KiB. Measure serialized UTF-8, not characters or the configured maximum alone. <!-- @impl: src/operators/application-workflow.ts::parseApplicationDecision --> <!-- @impl: src/operators/activity.ts::#applicationDecision --> <!-- @test: src/__tests__/operators/application-execution.test.ts (checks the actual %i-byte UTF-8 report independently of transport limits) -->

Through `OPERATOR`, `POST /v1/dispatcher/storage` accepts exactly `{operationId, operation: 'read', key}` → `{body: string | null}` or `{operationId, operation: 'write', key, body: string}` → `{written: true}`. Use a relative object key such as `reports/current.txt`. No empty, `.` or `..` segments, backslashes, `%`, `:`, `?`, `#` or control characters. The complete key including the parent’s [scoped prefix](operators.md#scoped-r2-storage) must fit 1,024 UTF-8 bytes. `dispatcherRequestBytes` bounds each encoded envelope, including escaped output. The original delivery, operation budget and current grants apply even on replay. No tool or recovery binding can access this route. <!-- @impl: src/operators/dispatcher-storage.ts::prepareDispatcherStorage --> <!-- @impl: src/operators/activity.ts::dispatcherOperation -->

<a id="delegated-catalog-review"></a>
**Delegated Catalog review.** Only on the [manager’s opted-in personal Catalog schedule](operators.md#delegate-scheduled-catalog-review), an application declaring `catalog-review`, `inference` and a schedule can use `POST /v1/dispatcher/catalog-review` over `OPERATOR`. No human endpoint, tool, recovery call or manual run has this grant. <!-- @impl: src/operators/activity.ts::#applicationState --> <!-- @impl: src/operators/registry.ts::applyCatalogReview -->

- `operations.pendingReviews(cursor = null)` sends `{operation: 'pending', cursor}`. Returns `{items, cursor}` with up to five pending versions, their package facts, requirements, changes, `valid` and `pin`. Follow the returned cursor until null.
- Treat submission text as untrusted data. Save the original `pin` (`id`, `revision`, `controlsRevision`, `bundleDigest`, `manifestDigest`, `fingerprint`) in the checkpoint. Never take it from a model response.
- Only in the application step consuming a confirmed answer, `operations.decideReview(pin, decision, reason)` sends `{operation: 'decide', pin, decision, reason}`. Supply a nonblank reason of at most 2,048 characters.
- `approve` requires verified package bytes and current policy. `flag` leaves the version pending for an administrator. Success returns `{status: 'approved' | 'flagged', revision}`. Neither decision publishes, installs or requests changes.

Stale or competing decisions return `409`. Check **Submissions** after a conflict or lost response. Never substitute a later build or replay an uncertain decision. Administrators see `automaticReview` with the decision, reason, time, manager, reviewer and run identifiers. <!-- @impl: src/operators/registry.ts::applyCatalogReview -->

Through the private application `OPERATOR` binding, `POST /v1/dispatcher/state` accepts:

```ts
{ operation: 'read', keys: string[] }
{ operation: 'compare-exchange', expected: [{key, version: string | null}], writes: [{key, value, coordination?}] }
```

Read returns `{entries}` containing `{key,status:'absent',version:null}`, owner-private `{key,status:'value',version,value}`, same-scope `{key,status:'coordination',version,coordination}`, `{key,status:'vacant',version}` after a verified release, or `{key,status:'conflict'}` without private payload. Optional `coordination` is explicitly nonprivate application JSON; Root stamps its approved operator/work-repository scope. Applications without that projection remain private.

A vacancy retains its non-null CAS version and discloses no prior private value; consuming it stamps the fresh authorized claimant. Compare/exchange returns `{status:'committed'|'conflict'}`; version mismatch commits no writes. Keys/values are bounded opaque application data, not arbitrary Registry paths. Root derives source/application scope, owner, installation, live Activity/generation and original deadline; current grants and release/configuration revisions remain mandatory. The application namespace does not import historical admissions, aliases or recovery audits. Unknown/malformed state fails closed. <!-- @impl: src/operators/activity.ts::#applicationState --> <!-- @impl: src/operators/registry.ts::applyApplicationState --> <!-- @impl: src/operators/application-state.ts::ApplicationStateStore --> <!-- @test: src/__tests__/operators/dispatcher-application-ownership.test.ts (checks every expected version before committing any member of a multi-key exchange) --> <!-- @test: src/__tests__/operators/dispatcher-application-ownership.test.ts (foreign %s receives neither private values nor replacement ownership) --> <!-- @test: src/__tests__/operators/dispatcher-application-ownership.test.ts (a private application cannot import or update retired admission keys, even after reconstruction) -->

`POST /v1/dispatcher/execution` accepts `{operation:'read'|'read-delivery'|'retire', key, version, activityId}` tied to an owned state entry and the original execution. A read returns `{status:'value', activityId, terminal}` (original verified settlement/collection facts, or `terminal:null` only for proven never-started work), or `conflict`/`unavailable`. Retirement returns `{status:'retired'|'held'|'conflict'|'unavailable', activityId}`. Only original non-admission/atomic retirement evidence permits retirement; no missing lease or arbitrary application-supplied ID does. These operations neither open an old SDK job nor decide application retry policy. <!-- @impl: src/operators/activity.ts::#applicationState --> <!-- @impl: src/operators/registry.ts::applyApplicationExecution --> <!-- @impl: src/operators/activity.ts::readApplicationExecutionFacts --> <!-- @impl: src/operators/activity.ts::retireApplicationExecution --> <!-- @test: src/__tests__/operators/application-execution.test.ts (returns opaque original result/checkpoint only with exact collection and settlement, without retiring or driving) --> <!-- @test: src/__tests__/operators/application-execution.test.ts (%s between read and retirement cannot consume a stale internal proof) -->

`read-coordination` and `release-coordination` use only `{key,version}`. Root selects the original internally and returns safe processing facts or a functional hold, never historical identities or private results. Release rechecks authority, original proof and version before creating a verified vacancy. Fenced no-write evidence for an unknown historical attempt requires explicit authorized recovery; it is not automatic failed-settlement proof. Only the current versioned application record can select the original delivery.

`read-delivery` selects the original submission from Root-stamped claim metadata, not application JSON or a caller-supplied safety flag. The first trusted delivery stays pinned across updates by the same owner/installation/Activity/generation; a new attempt uses its own Root binding rather than inheriting historical origin. Matching retained proof returns `{status:'delivery', activityId, generation, releaseDigest, inputDigest, terminalAt, settled:true, fenced:true, noExternalWrites, outcome:'completed'|'failed'}`. Root retains settlement before the next decision and closes the original write status with that decision. Unrelated later work need not complete. Unlike ordinary historical `read`, `read-delivery` does not enter the historical archival path. Missing, malformed or mismatched proof is unavailable, never fabricated settlement or permission to retry effects. See [REQ-OPERATOR-211](../../sdd/spec/operators.md#req-operator-211-original-delivery-evidence). <!-- @impl: src/operators/activity.ts::readApplicationExecutionFacts --> <!-- @test: src/__tests__/operators/application-execution.test.ts (links a pre-receipt claim to its recovered GitHub write, not to the next independent assessment) -->

Authorized shared-coordination recovery uses the existing browser-management authentication and CSRF boundary. `POST /api/operator-management/installations/:installationId/recovery/preview` takes `{revision, after?}` and returns `{items, nextCursor, scopeCursor?}`; each item has `{key, version, label, status:'resettable'|'blocked', reason}`. Follow opaque cursors to completion before resetting; scope discovery also advances through bounded pages. Retain the returned `scopeCursor` unchanged. `POST` to the same installation's `/recovery/reset` takes `{revision, requestId, entries:[{key,version}], scopeCursor?}` with a UUID request ID and at most 64 entries. It returns `{requestId, reset, skipped:[{key,reason}]}`. Repeat an uncertain request with its exact original body and ID, never a fresh ID. <!-- @impl: src/routes/operator-management.ts::recoverInstallation --> <!-- @impl: src/operators/registry.ts::recoverApplication -->

Recovery requires package metadata, current management authority, matching application/work-repository scope, version-matched state and closed, fully accounted no-write execution. Root verifies the original stored identity internally; the requester need not be that actor. Original records, private history and admission/effect evidence remain retained. A Root-verified vacancy preserves original and requester provenance through successor updates; package-written reset values alone grant no replacement. <!-- @impl: src/operators/activity.ts::readRecoveryFacts --> <!-- @impl: src/operators/registry.ts::recoverApplication --> <!-- @impl: src/operators/application-state.ts::verifyApplicationStateRecovery --> <!-- @impl: src/operators/application-state.ts::ApplicationStateStore -->

A missing SDK receipt is neither non-admission proof nor an automatic refusal of otherwise qualified recovery. A private `/step` with `kind: "recovery"` supplies package-owned scope and proposals with no network or `OPERATOR` binding. Root validates and commits them; no recovery call starts an SDK job, schedules work, or changes configuration. Installation, scope and request conflicts return `409`; individual changed records appear in `skipped` within a successful, possibly partial response. Denied authority is non-disclosing `404`, and unavailable recovery services return `503`. See [REQ-OPERATOR-210](../../sdd/spec/operators.md#req-operator-210-owner-authorized-application-state-recovery); hosted acceptance remains separate. <!-- @impl: src/operators/application-recovery.ts::callApplicationRecovery --> <!-- @impl: src/operators/registry.ts::recoverApplication --> <!-- @impl: src/routes/operator-management.ts::recoverInstallation -->

Historical execution inspection reads native KV full values sequentially (`limit: 1`, using the documented `noCache` hint), without a total-record/history cutoff or a new index. When capture is authorized, complete originals are flushed to the encrypted archive before the next value; only proof metadata is retained for execution decisions. This does not replace stored payloads with digests or truncate raw diagnostics. Other existing 128-entry metadata scans are unchanged. <!-- @impl: src/operators/activity.ts::#applicationExecutionSnapshot --> <!-- @test: src/__tests__/operators/application-execution.test.ts (retains complete supported large responses without exceeding the source live-payload allowance) --> <!-- @test: src/__tests__/operators/application-execution.test.ts (persists each large history page before reading the next and reconstructs every original record) -->

Original admission and current observation policy independently govern historical capture; current logging cannot enable or copy an original OFF/unknown-policy record. Interrupted/unprovable capture remains incomplete, never evidence of absence or safe replay. Complete encrypted DO persistence and independently reconstructed readback remain required under [REQ-OPERATOR-090](../../sdd/spec/operators.md#req-operator-090-protected-raw-execution-logs) and [REQ-OPERATOR-091](../../sdd/spec/operators.md#req-operator-091-protected-raw-logging-transport-and-delivery), for manual and automatic intake. <!-- @impl: src/operators/activity.ts::#applicationExecutionCapture --> <!-- @impl: src/operators/activity.ts::#correlateApplicationCapture --> <!-- @test: src/__tests__/operators/application-execution.test.ts (original=%s current=%s captures only proven ON history) --> <!-- @test: src/__tests__/operators/dispatcher-application-ownership.test.ts (original=%s current=%s does not copy historical responses into the current archive) -->

These application callbacks are not owner diagnostic APIs. Existing passive v2 reads/export provide bounded metadata; the separately authorized private raw archive provides complete captured originals. Neither surface grants replay or execution authority. Source implementation, generated package CI, compatible Root delivery and hosted acceptance are distinct pending gates.

<a id="protected-action-discovery"></a>
### Protected Action discovery [REQ-OPERATOR-215](../../sdd/spec/operators.md#req-operator-215-protected-action-discovery) <!-- @impl: src/routes/operator-webhook.ts::app --> <!-- @impl: src/operators/review-boundary-claim.ts::discoverVerifiedBoundaryAction -->

`POST /operator-webhook/v1/activities/claims/discovery` is Enterprise-only and uses the same bounded claim JSON and signed protected Action OIDC identity described below. `200` returns a bounded `match` or `no-match` observation; uncertain service/identity observation returns `503 { status: "unavailable" }`. Invalid bodies return `400`, missing/invalid bearer `401`, wrong method `405`, and non-Enterprise `404`. Responses are `no-store`; discovery never consumes the start handoff, returns capabilities or authorizes work.

### Protected Action boundary claim [REQ-OPERATOR-054](../../sdd/spec/operators.md#req-operator-054-protected-action-claim-and-stop-fence) <!-- @impl: src/routes/operator-webhook.ts::app --> <!-- @impl: src/operators/review-boundary-claim.ts::claimVerifiedBoundaryAction -->

`POST /operator-webhook/v1/activities/claims/boundary` is Enterprise-only. It requires a signed GitHub `pull_request_target` OIDC bearer for the configured protected workflow and deployment audience, not a browser Access JWT. Its `application/json` body is at most 4096 bytes and contains exactly positive integers `repositoryId`, `pullRequest`, `runId`, `runAttempt` and lowercase 40-character SHA strings `head`, `base`, `mergeBase`; a stalled body is cancelled after two seconds.

On verified current PR/run, human authority and session generation, `200` returns `{ activityId, origin, startCapability, repositoryId, pullRequest, head, base, mergeBase, workflowId, runId, runAttempt, generation, contextDigest }` once; `generation` is the session lifecycle generation, while `contextDigest` is the prepared context digest. Invalid bodies return `400`, absent Action bearer `401`, denied claims `403`, stale/absent handoffs `409`, and uncertain claims `503`; none return the capability. Responses are `no-store`. A lost successful response cannot redeem the consumed handoff again.

<a id="protected-publication-journal"></a>
### Protected publication journal [REQ-OPERATOR-055](../../sdd/spec/operators.md#req-operator-055-pr-wide-publication-ordering) <!-- @impl: src/routes/operator-webhook.ts::app --> <!-- @impl: src/operators/review-boundary-claim.ts::operateBoundaryPublication -->

`POST /operator-webhook/v1/activities/claims/publication` is Enterprise-only. Its signed protected `pull_request_target` OIDC bearer has a deployment-specific audience, distinct from the start-claim audience. Strict JSON (at most 4096 bytes; two-second stalled-body deadline) binds numeric repository/PR/workflow/run/attempt, exact head/base/merge-base, activity and session/terminal-drive generations, context and effect digests, one `artifact|comment|check` effect, and `begin|read|complete`. Only `complete` accepts a positive numeric `externalId`.

The parent rechecks protected workflow bytes and current GitHub PR, the consumed run handoff, and non-driving collected terminal Activity metadata before the Registry records an effect. `200` returns `new` once, then `pending` until a trusted publisher-reported numeric external ID is acknowledged; the journal binds only that ID as `published` metadata, not as GitHub provenance. No bearer, browser JWT, GitHub credential or result bytes are returned. Invalid JSON returns `400`, absent OIDC `401`, denied identity `403`, stale/conflicting context `409`, and uncertain I/O `503`; all responses are `no-store`.

A pending receipt never authorizes a blind second write. Execution expiry does not renew a start capability: existing receipts remain reconcilable, but new effects are denied. This journal does not itself prove independent GitHub publication, current check selection or required-check activation.

### Protected publication preparation [REQ-OPERATOR-056](../../sdd/spec/operators.md#req-operator-056-independent-review-publication) <!-- @impl: src/routes/operator-webhook.ts::app --> <!-- @impl: src/operators/review-boundary-claim.ts::prepareBoundaryPublication -->

`POST /operator-webhook/v1/activities/claims/publication-preparation` is an existing Enterprise-only read of frozen evidence, not publication or new execution. The signed protected Action OIDC bearer uses this route's own deployment audience and the verified exact reusable-runtime pin. Strict JSON has the same 4096-byte/two-second body bound and exact repository/PR/head/base/merge-base/workflow/run/attempt/activity/session-generation/terminal-generation/context binding as the journal, but supplies `resultDigest` instead of `effect`, `digest`, `operation` or `externalId`.

`200 { status: "ready", projection }` is returned only after current human/installation/claim/PR/session checks and matching collected terminal evidence. The projection contains `schemaVersion`, `admission`, `context`, `contextDigest`, resource and packet descriptors, frozen `initialization`, `packetDigest`, `resultDigest` and `activityGeneration`; the response is bounded to 64 KiB and contains no credential. Absent or changed evidence cannot be substituted by caller labels. Invalid JSON returns `400`, absent/malformed bearer `401`, denied identity `403`, stale context `409`, uncertain I/O `503`, wrong method `405` and non-Enterprise `404`; all responses are `no-store`.

This contract authenticates existing evidence; it does not define Review lanes, report or comment format, finding clearance or check conclusions. Those belong to [Conductor's protected publisher](https://github.com/nikolanovoselec/codeflare-operator-conductor/blob/develop/sdd/spec/conductor.md#req-conductor-005-trusted-boundary-reviews-action-and-publisher). Root's current compatibility publisher and fixed adapters remain implemented here; the docs split does not replace them or prove deployment.

### Webhook activity endpoint details [REQ-OPERATOR-029](../../sdd/spec/operators.md#req-operator-029-capability-authenticated-webhook-edge) <!-- @impl: src/routes/operator-webhook.ts::app --> <!-- @impl: src/operators/activity.ts::OperatorActivity -->

For activity-specific webhook operations, only continuation accepts a request body: `Content-Type: application/json` and at most 128 bytes of JSON with exactly one positive integer `generation`; a stalled body is cancelled after two seconds. Start, status and result reject bodies.

These activity-specific operations are throttled to 30 requests/minute per edge key. All webhook operations use `Cache-Control: no-store` and remain within the narrow managed Access bypass. Start success queues one admitted activity and returns its read capability once. Status is non-consuming and returns metadata including generation, never result bytes. Continuation atomically claims only the observed waiting generation and refuses a duplicate or stale generation. Result returns `202` while not ready. The first terminal redemption consumes status/continuation authority before delivery; the same read capability can reread the identical terminal evidence within its original bounded lifetime, without restarting work or renewing authority. <!-- @impl: src/routes/operator-webhook.ts::app --> <!-- @impl: src/operators/activity.ts::redeemWebhookResult --> <!-- @impl: src/routes/setup/access.ts::upsertOperatorWebhookBypassAccessApp -->

| Operation outcome | Status | Response envelope |
|---|---:|---|
| Start queued | `200` | `{ "ok": true, "phase": "queued", "readCapability": "<capability>" }` |
| Status available | `200` | `{ "ok": true, "terminal": false, "status": "queued", "generation": 0 }` before the first drive while authority is valid; pre-drive expiry instead reports `status: "expired", terminal: true, generation: 0`. A waiting drive reports its observed generation. Terminal status never includes result bytes |
| Continuation claimed | `200` | `{ "ok": true, "phase": "queued" }`; a stale or already-claimed generation returns `409` |
| Result not ready | `202` | `{ "error": "Webhook capability operation rejected", "code": "WEBHOOK_NOT_READY" }` |

These fixed envelopes are produced by the webhook route from the durable activity result. The adapter fixture asserts start, generation-free status and not-ready result envelopes, no-store and capability nonreflection only. <!-- @test: src/__tests__/routes/operator-webhook.test.ts (routes fixed operations with exact response shapes, no-store and no token reflection) --> The separate continuation fixture asserts its queued envelope, invalid-body rejection and stale-generation 409. <!-- @test: src/__tests__/routes/operator-webhook.test.ts (REQ-OPERATOR-029: continuation wire response acknowledges work without echoing capability or issuing new authority) --> Durable continuation assertions cover waiting generations 1/2, duplicate claims and stale-generation denial. <!-- @test: src/__tests__/operators/activity-state.test.ts (REQ-OPERATOR-053: webhook continuation is single-use for each durable waiting generation) --> The terminal-outcome fixture covers expired result redemption, not the exact pre-drive status envelope. <!-- @test: src/__tests__/operators/activity-state.test.ts (REQ-OPERATOR-006: returns bounded terminal evidence for %s without rerunning work) --> Exact queued/expired generation-zero status assertions remain missing T08 evidence; neither these fixtures nor source anchors supply deployed acceptance.

Non-enterprise or unknown routes return `404`; an invalid method returns `405`; invalid or unexpected bodies return `400`; throttling returns `429`; and missing or invalid capability returns `401`. Durable capability outcomes map expiry to `410`, consumed/already-started to `409`, missing preparation to `404`, admission or authority denial to `403`, and uncertain/unavailable service to `503`. Static assets run the Worker first for every request, so `/operator-webhook/*` reaches Worker logic before SPA fallback. <!-- @impl: wrangler.toml::run_worker_first = true --> <!-- @impl: src/routes/operator-activities.ts::app --> <!-- @impl: src/routes/operator-webhook.ts::app --> <!-- @impl: src/operators/orchestrator.ts::runOperatorActivity -->

<a id="installed-dispatcher-connection"></a>
### Dispatcher enablement

`POST /api/operator-management/installations/:installationId/enable` accepts `{revision, enabled}`. An authorized manager uses the current revision, verified human identity and same-origin CSRF protection. Promotion and configuration leave the installation disabled. Enable checks current permissions, the approved descriptor and exact stored application bytes. An inference-enabled application also needs a valid [owner default](#dispatcher-inference-setup). It returns the updated installation, not credentials or a deployment handle. A stale selection conflicts. <!-- @impl: src/routes/operator-management.ts::app --> <!-- @impl: src/operators/registry.ts::setManagementInstallationEnabled --> <!-- @test: src/__tests__/operators/dispatcher-installation.test.ts (binds enablement and admission to the exact approved application: %s) -->

There is no connection setup, installation secret, per-installation Worker, public application control route or automatic schedule activation. Use [explicit schedule activation](#schedule-activation) after enablement.

### Operator permissions

`GET /api/operator-activities/installations` advertises `canImportGithub: true` for eligible private creators and `canImportLocal: true` only with a local compiler policy. A local copy has `trust: "local-build"`; it is not a verified GitHub release. Administrator access responses return `allowLocalBuilds` (default `false`), never the compiler pin. A new `true` opt-in requires permissions and explicit limits and uses the managed compiler. Omitting the field or resending `true` while enabled preserves an existing approval, including a legacy pin. Sending `false` revokes local trust without deleting copies or affecting verified GitHub imports. Client compiler pins and non-boolean choices are invalid.

`GET /api/operator-management/operators` pages authorized registrations and, for [administrators](../../sdd/spec/operators.md#req-operator-242-administrator-catalog-inventory-and-labels) only, one `catalogOnly: true` row per approved submission definition. `query`, `profile`, `realm` and shared-only `state=enabled|disabled` apply before the ID `cursor` and `limit` (default 50, maximum 100). A submitted row describes the latest approved version; `publication` is null until first publication, and `audience.mode: "nobody"` denotes withdrawal. [Inspect or publish a version](operators.md#publish-one-version-to-the-catalog).

For approved GitHub submissions, read `updatePin` on the administrator list item or `operator.updatePin` in detail. Its `{releaseId, controlsRevision, publishedAt}` identifies the approved build with the latest GitHub publication time, regardless of Catalog audience. [REQ-OPERATOR-237](../../sdd/spec/operators.md#req-operator-237-administrator-submission-review) <!-- @impl: src/operators/registry.ts::approvedCatalogSummary -->

`POST /api/operator-management/operators/:operatorId/catalog-update` requires a reverified administrator, CSRF and that administrator’s current GitHub grant. Registrations, local builds, private records and non-administrators are ineligible (`404`). Use the Operator `revision`, `controlsRevision` and baseline `releaseId` for all three actions. <!-- @impl: src/routes/operator-management.ts::catalogUpdateBody --> <!-- @impl: src/routes/operator-management.ts::app -->

- **Check:** Send `{action: "check", revision, controlsRevision, releaseId}`. This read returns `{candidate: null}` for an exact match or `{candidate}` with verified package facts, changes, source and build evidence, ID and fingerprint.
- **[Assess](../../sdd/spec/operators.md#req-operator-246-read-only-catalog-update-safety-review) (REQ-OPERATOR-246 AC1–4):** Set `action: "assess"` and add the candidate’s `fingerprint`. Codeflare rechecks authority, grant, source and exact build. Stale pins or a changed build yield no recommendation.
- **[Approve](operators.md#check-approved-submissions-for-updates):** Set `action: "approve"` and include the reviewed `fingerprint`. Codeflare verifies the newest listed release again and returns `{releaseId, fingerprint}` for the new approval. No audience, installation or private copy changes.

Assessment returns the fingerprint, source commit, bundle digest, added access and setup, static signals, module count and recommendation (`hold`, `review`, `low-risk`). In Code and Vibe, [`admin.assessUpdate`](../references/operator-admin-commands.md#assess-a-github-update) uses the authenticated browser to check and assess only. Neither action executes modules, approves, publishes or installs. After a conflict (`409`) or unconfirmed reply, refresh and check the approval history. Never replay an approval automatically. <!-- @impl: src/operators/registry.ts::reviewCatalogUpdate --> <!-- @impl: src/operators/catalog-update-safety.ts::assessCatalogUpdate -->

Only an administrator receives the `catalog` field on `GET /api/operator-management/operators/:operatorId`. It includes `controlsRevision` and per-release publication records (`releaseId`, `manifestDigest`, `bundleDigest`, `revision`, `audience`). `releases[].valid` reports current publication eligibility independently of approval. A `catalogOnly` detail returns only `operator`, approved `releases` and `catalog`, with no installation or grants. Registration mutations on that ID return 404. This is not a consumer listing.

`POST /api/operator-management/operators/:operatorId/display-name` accepts only `{revision, controlsRevision, displayName}` from a current administrator with CSRF protection. Use a single-line nonblank label of at most 256 characters. Success returns the new Operator `{revision}`; stale revisions return 409 and inaccessible definitions return 404. The management API preserves `name` and adds `displayName`. In `GET /api/operator-activities/catalog`, `name` is the current label and `packageName` retains the verified name when renamed. Availability, publication revisions, package digests and personal names do not change. [Catalog inventory and labels](../../sdd/spec/operators.md#req-operator-242-administrator-catalog-inventory-and-labels).

`POST /api/operator-management/operators/:operatorId/publication` requires a current administrator, CSRF, the operator `revision`, `controlsRevision`, `releaseId`, `manifestDigest`, `bundleDigest`, `publicationRevision` (0 for a first publication) and `audience: {mode, users, groups}`. Use `everyone`, `selected` with at least one identity, or `nobody` to withdraw. Send empty lists outside `selected`. Groups are issuer-bound and Enterprise-only. The response is `{revision}` for this publication. Stale versions, controls, digests and disabled or unapproved releases conflict (409); managers and private sources are not eligible (404). [Publication and withdrawal](operators.md#publish-one-version-to-the-catalog) never change the central invoker grant.

Only a verified administrator can read or update `/api/operator-management/access`. `POST` requires CSRF and the current `revision`. `permissions` has four separate keys: `use`, `createPrivate`, `schedule`, `manageShared`. Each takes `{mode, users, groups}` with mode `nobody`, `everyone` or `selected`. Non-selected modes require empty lists. Groups are Enterprise-only `{issuer, id}` pairs. The profile returns only the caller’s effective `operatorPermissions` booleans. A management assignment does not authorize personal runs or access to another owner’s history.

`capabilityLimits` contains `private` and `curated` rules. Each has booleans `inference`, `githubRead`, `githubWrite`, `automatic` and `r2`, plus `httpHosts` and `portalTools` allowlists. Writes require reads. Portal entries use exact `mcp:portal:tool` grants within the environment ceiling. In both Enterprise and onboarding, either source may enable `r2` within the `storage` ceiling. [Scoped R2 access](operators.md#scoped-r2-storage) does not give a Dispatcher a direct bucket binding. The registry selects the source; clients cannot provide a trust category. Once configured, limits cannot be omitted from a subsequent save. `409 OPERATOR_CAPABILITY_LIMIT` indicates that the selected release needs a blocked action.

`GET /api/operator-management/options?scope=permissions` returns administrator-only directory choices and limits without loading model routes or inspecting the caller’s inference settings. Do not combine this scope with `installationId`. The editor shows authorized saved permissions read-only until these choices are available. <!-- @impl: src/routes/operator-management.ts::managementContext -->

#### Submission queue views

For [administrator submission review](../../sdd/spec/operators.md#req-operator-237-administrator-submission-review), `GET /api/operator-management/submissions` accepts one of these views:

- `view=operators` groups before paging and returns totals and a highlighted version per Operator. Optional arguments: `filter` (`all`, `pending` or `approved`), `query` and `cursor`.
- `view=history` requires `operatorId` and `exclude` (the highlighted submission ID). Use `cursor` to page through five other versions at a time.
- `view=release` requires matching `operatorId` and `id` and returns only the selected review, including validation, package metadata, changes, decision and publication status.

#### Remove or restore a Catalog listing

`GET /api/operator-management/operators` defaults to listed entries for administrators ([REQ-OPERATOR-253](../../sdd/spec/operators.md#req-operator-253-recoverable-catalog-removal)). Use `?removed=1` for the separate administrator-only inventory. Each administrator row has a `listing` snapshot: `{action, revision, controlsRevision, count, fingerprint}`. `action` is `remove` or `restore`. `count` is the number of published versions and may be zero. Removed Operator and approved submission details include `catalogRemoved: true`.

Send that snapshot to `POST /api/operator-management/operators/:operatorId/listing` with CSRF protection. Codeflare rechecks the administrator, revisions, enabled state, versions and audiences before changing the listing. Removal withdraws all published versions atomically. Restoration never republishes. Neither changes shared execution privileges, configurations or history. Success returns `{removed, withdrawn}`. On 409, refresh and confirm the new snapshot. [Administrator instructions](operators.md#remove-an-operator-from-the-catalog). <!-- @impl: src/operators/registry.ts::setCatalogListing -->

#### Withdraw all published versions

For [withdrawal without removing the listing](../../sdd/spec/operators.md#req-operator-242-administrator-catalog-inventory-and-labels), a current platform administrator confirms the published versions. Send the inventory item’s `withdrawal` snapshot (`revision`, `controlsRevision`, `count`, `fingerprint`) as the body of `POST /api/operator-management/operators/:operatorId/withdraw` with CSRF protection. Codeflare rechecks administrator access and withdraws the confirmed set together. Success returns `{withdrawn: count}`. On 409, refresh the inventory and reconfirm; do not retry the old snapshot.

### Dispatcher inference setup

`GET /api/operator-management/options?installationId=…` previews the invoking caller’s configured default, not an installation preference. It does not read credentials. `POST /api/operator-management/installations/:installationId/enable` with `enabled: true` verifies setup for a Dispatcher release requesting inference. Onboarding uses only the caller’s saved Pi-native default. Inference setup neither calls the model nor refreshes Pi credentials. Declared GitHub write targets separately require an owner connection. Repository metadata checks use the protected GitHub transport, including any required renewal. <!-- @impl: src/routes/operator-management.ts::manualInference --> <!-- @impl: src/routes/operator-management.ts::requireDispatcherSetup -->

| Status | Code | Action |
|---|---|---|
| 409 | `PI_MODEL_REQUIRED` | Select a supported provider and model in a Pi session and sync. |
| 409 | `PI_LOGIN_REQUIRED` | Sign in to the selected provider in a Pi session and sync. |
| 409 | `DISPATCHER_GITHUB_REQUIRED` | Connect GitHub with write access to every configured repository. |
| 503 | `DISPATCHER_GITHUB_UNAVAILABLE` | Recheck repository access and transport availability. |
| 409 | `DISPATCHER_DEFAULT_REQUIRED` | Configure a verified default Gateway route or target. |
| 409 | `DISPATCHER_INFERENCE_DENIED` | Check invocation rights, source approval, route and reasoning restrictions. |
| 503 | `DISPATCHER_SETUP_UNAVAILABLE` | Recheck current authority and saved-profile availability before retrying. |

Configuration does not accept a `gatewaySelection`. Dispatcher has no workspace Host inference or credential endpoint. See [operator setup](operators.md#operator-inference-intersection).

### Protected Review workflow enrollment

Both requests are Enterprise-only and require a verified platform administrator, CSRF protection and the existing GitHub workflow authority. <!-- @impl: src/routes/operator-management.ts::enrollmentContext --> [Enterprise and mutation middleware](../../src/routes/operator-management.ts#L101-L123). <!-- @impl: src/routes/operator-management.ts::requireMutationCsrf --> <!-- @impl: src/operators/boundary-action-installation.ts::context -->

They accept a strict JSON object with `repositoryUrl`, `protectedRef` (`refs/heads/main`, `refs/heads/develop` or `refs/heads/master`) and `installationId`. See [Dormant Review enrollment](deployment.md#dormant-review-enrollment) for operator steps. <!-- @impl: src/routes/operator-management.ts::boundaryEnrollmentBody -->

| Method | Path | Auth | Implements | Description |
|---|---|---|---|---|
| POST | `/api/operator-management/boundary-actions/propose` | Platform admin, CSRF | [REQ-OPERATOR-064](../../sdd/spec/operators.md#req-operator-064-protected-workflow-enrollment-and-discovery) AC1/AC5 | Return `202 { status: "pending", pullRequest }` for the ordinary proposal PR. No protected-base write or activation. <!-- @impl: src/operators/boundary-action-installation.ts::proposeBoundaryWorkflow --> <!-- @impl: src/routes/operator-management.ts::app.post('/boundary-actions/propose', --> |
| POST | `/api/operator-management/boundary-actions/verify` | Platform admin, CSRF | [REQ-OPERATOR-064](../../sdd/spec/operators.md#req-operator-064-protected-workflow-enrollment-and-discovery) AC2–AC4 | Return `200 { status: "installed", enabled: false, workflowId }` only after matching the protected-base workflow and maintained runtime. No start authority. <!-- @impl: src/operators/boundary-action-installation.ts::verifyBoundaryWorkflow --> <!-- @impl: src/routes/operator-management.ts::app.post('/boundary-actions/verify', --> |

## Internal Review enrollment

This fixed outbound Worker lookup serves ordinary Enterprise sessions under [REQ-OPERATOR-053](../../sdd/spec/operators.md#req-operator-053-enterprise-pr-boundary-review-handoff). It is not a public HTTP route or an Operator execution grant. Owner identity comes from parent-bound bucket, session and user properties, never the request body. The owner and session generation are checked before and after enrollment lookup; no Activity, Conductor or native-provider grant is required. <!-- @impl: src/operators/dispatcher-owner-inference.ts::OperatorOwnerInferenceAuthority -->

| Method | Fixed URL | Request | Response |
|---|---|---|---|
| POST | `https://operator.internal/v1/review/applicability` | Exactly `{ "repository": "owner/repo" }`; no query or fragment; UTF-8 JSON bounded to 4096 bytes and a five-second body-read budget | `200 { "selection": "local" }`, with `Cache-Control: no-store`; selection is `local`, `remote-candidate` or `unavailable` |

Absent or disabled enrollment, or enrollment only for another known repository, returns `local`. Matching enabled enrollment or an enabled legacy record without repository identity returns `remote-candidate`; this still requires exact-PR trust and authorization. An unreadable or malformed enrollment configuration returns `unavailable`. Invalid input, missing ownership or a changed session returns `403 { "error": "Owner inference denied" }`, also with `no-store`. Selection neither launches Review nor clears a boundary. <!-- @impl: src/operators/review-enrollment.ts::selectReviewEnrollment -->

## Private Hermes shutdown Host API

The owning Durable Object forwards these calls with the existing private Host bearer. Ordinary forwarding rejects the merge and saved-snapshot paths and the final-sync opt-in header. <!-- @impl: src/container/index.ts::forwardExisting -->

| Request | Result |
|---|---|
| `POST /internal/final-sync` with `x-codeflare-hermes-merge: 1` | `200 { synced: true, snapshotId? }` confirms final save within the configured sync scope, not consolidation. |
| `POST /internal/hermes-saved-snapshot` | `200 { snapshotId }` binds a validated R2 digest; `null` means none is usable. `404` means unavailable or unsupported method; `503` means lookup failed. |
| `POST /internal/hermes-merge` | `404` if the Host merge service is unavailable; `409` for an invalid request or no matching validated snapshot. For `200`, inspect the merge result; HTTP success alone does not prove publication. `pending` may include `diagnostic: "<stage>:<reason>"` for diagnostics; The stage and reason stay internal to shutdown coordination and logging. <!-- @impl: host/src/hermes-shutdown-runtime.ts::createHermesShutdownRuntime --> |

An absent `snapshotId` means final save did not identify a snapshot; Retry can still use the saved-copy lookup below if the final save was confirmed. Readable objects alone do not prove that an interrupted upload completed. The matching non-Enterprise generation can return `200 { synced: true, reason: "hermes-legacy-baseline-absent", generation }` for a proven legacy store. This permits save-only teardown, not merge, Retry, exit, or deletion confirmation. An opted-in final-sync request to a headless Retry Host returns `409 { synced: false, reason: "invalid-hermes-launch" }` before dispatch and is not retryable. <!-- @impl: host/src/request-router.ts::createRequestHandler --> <!-- @impl: src/container/hermes-shutdown.ts::mergeAfterFinalSave -->

Final save does not confirm workspace upload when workspace sync is off. A structured refusal before dispatch or terminal failure permits up to three retries, within one shared three-minute budget. Each retryable response must include `synced: false`. The accepted responses are pre-dispatch `409 disk-space-blocked` with `syncDispatched: false`, `503 hermes-save-not-started`, `503 hermes-merge-unavailable`, `503 daemon-not-running`, and terminal `500 bisync-failed`. A timeout or lost acknowledgement does not prove an earlier save finished and cannot authorize another dispatch. Pi transcript release and foreground exit warnings are advisory for Hermes. The Host reports `409 hermes-disabled-at-startup` only when the local marker exactly matches the current session and generation and readiness is unambiguously absent. A matching acknowledgement permits ordinary teardown without claiming a save or merge. <!-- @impl: host/src/request-router.ts::createRequestHandler --> <!-- @impl: src/container/hermes-shutdown.ts::mergeAfterFinalSave -->

When no current snapshot is confirmed, the Worker can call `POST /internal/hermes-saved-snapshot` on the authenticated Host. It reads and validates the existing R2 session snapshot and binds its digest for merge; it does not save live files. Headless Retry uses this lookup only after a confirmed final save when the digest is unpinned. If Retry cannot verify a usable saved copy, the session remains **Memory consolidation failed**. A failed lookup does not authorize a merge. Explicit queued Delete still completes after confirmed graceful exit; neither Stop nor Delete removes the R2 snapshot directly. <!-- @impl: host/src/hermes-shutdown-service.ts::createHermesShutdownService --> <!-- @impl: src/container/index.ts::saveAndMergeHermes --> <!-- @impl: src/container/index.ts::retrySavedHermes -->

For the merge request, send `{ intent, snapshotId, deadline, allowPersonalPiProviders, gateway? }`. The snapshot must match the saved snapshot bound for that session. The deadline is a future Unix time in milliseconds within the 20-minute budget. `allowPersonalPiProviders` is a boolean. Optional `gateway` includes `model`, `contextWindow`, and optional `reasoning` and `reasoningLevels`.

The live Host consumes the saved-snapshot match before starting the merge. An unsuccessful result or lost acknowledgement does not authorize replaying the live request. The owning Durable Object reconciles the outcome; if the stopped session retains an eligible snapshot, [headless Retry](container.md#teardown-orchestration) uses that original snapshot without retiring a writer or saving again. <!-- @impl: host/src/hermes-shutdown-service.ts::createHermesShutdownService --> <!-- @impl: src/container/session-shutdown-queue.ts::advanceShutdownQueue --> <!-- @impl: src/container/index.ts::retrySavedHermes -->

For a current Host’s `200`, inspect the JSON `status` field: `merged` includes a receipt bound to the source owner, session, generation, intent, and exact snapshot after verifying all four masters, `skipped` is a verified no-op, and `pending` does not confirm a merge. The owning Durable Object treats a legacy receipt with a `revision` as unconfirmed even if the Host returns `200` and `merged`. <!-- @impl: src/container/hermes-shutdown.ts::verifiedHermesMerge --> <!-- @impl: host/src/request-router.ts::createRequestHandler --> <!-- @impl: host/src/hermes-shutdown-service.ts::createHermesShutdownService -->

## Internal Operator Host APIs

These routes are private container-host contracts for a restricted operator session; they are not public Worker endpoints. Every request first requires the container Bearer token. The routes exist only when trusted parent startup supplied the matching operator service configuration, use `Cache-Control: no-store`, accept at most 64 KiB of JSON, and are governed by [REQ-OPERATOR-021](../../sdd/spec/operators.md#req-operator-021-structured-owned-pi-conversation) and [REQ-OPERATOR-023](../../sdd/spec/operators.md#req-operator-023-explicit-operator-synchronization). Candidate input cannot choose the activity, Codeflare session, filesystem root, model, tools, bucket, R2 credentials, policy, remote prefix, or authority deadline.

### Structured Pi

| Method | Private host path | Request | Success response | Errors |
|---|---|---|---|---|
| POST | `/internal/operator/pi/auth-bind` | Exactly `{ descriptor, auth, expiresAt, env? }`, as defined below; no query parameters | `200 { bound: true }`; installs the private derived request auth for the trusted native profile | `400 PI_REQUEST_INVALID`; `409 PI_OPERATION_CONFLICT` for a mismatched descriptor or changed binding; `409` login recovery (below); `500 PI_OPERATION_FAILED` |
| POST | `/internal/operator/pi/ensure` | Empty JSON object; native execution requires an installed private auth binding | `200 { conversationId, ready: true }`; creates once or reopens only the exact persisted conversation | `400 PI_REQUEST_INVALID`; `409 PI_OPERATION_CONFLICT` if the owned conversation is lost or cannot be reconciled; `409` login recovery (below); `500 PI_OPERATION_FAILED` |
| POST | `/internal/operator/pi/tasks` | Prompt form: `{ taskId, digest, text, mode }`, where mode is `prompt`, `follow-up`, or `steer`. Native-tool form: `{ taskId, digest, mode: "tool", toolName, arguments }`. IDs are 1–128 safe characters, digest is lowercase SHA-256, and text/tool arguments are bounded to 32 KiB. | `202 { taskId, status, authFailure? }`; stable task identity reconciles an exact repeat. Tool mode invokes only an active tool already approved by the trusted Pi profile. | `400 PI_REQUEST_INVALID`, `PI_TASK_IDENTITY_INVALID`, or `PI_TOOL_TASK_INVALID`; `409 PI_OPERATION_CONFLICT` for changed identity, busy state, or a full pending follow-up/steer slot; `409` login recovery (below); `500 PI_OPERATION_FAILED` |
| GET | `/internal/operator/pi/events?cursor=<sequence>` | Optional nonnegative safe-integer cursor; no other query keys | `200 { events, nextCursor, gap }`; at most 100 events and 64 KiB of summed serialized event payloads (sequence/wrapper, array, and response-envelope bytes are additional), with `gap: true` when retained history no longer covers the cursor | `400 PI_REQUEST_INVALID`; `500 PI_OPERATION_FAILED` |
| POST | `/internal/operator/pi/tasks/:taskId/abort` | Empty JSON object | `200 { taskId, status: "cancelled" }` after SDK abort and current prompt settlement | `400 PI_REQUEST_INVALID`; `404 PI_TASK_NOT_FOUND`; `409 PI_OPERATION_CONFLICT`; `500 PI_OPERATION_FAILED` |

The private native `auth-bind` descriptor must exactly match trusted parent startup: `{ ownerKey, activityId, sessionId, generation, selectionDigest, profileDigest, deadline }`, with no extra fields. `ownerKey`, `selectionDigest` and `profileDigest` are lowercase SHA-256 digests; Activity/session IDs use 1–128 alphanumeric, underscore or hyphen characters; `generation` and the epoch-millisecond `deadline` are positive safe integers. Candidate input cannot select or replace this binding. <!-- @impl: host/src/operator-pi-auth.ts::parsePiAuthDescriptor --> <!-- @impl: host/src/operator-pi-auth.ts::OperatorPiAuthBinding -->

`auth` contains only derived Pi `ModelAuth` fields `{ apiKey?, headers?, baseUrl? }`, never raw saved API-key/OAuth records or refresh tokens. Optional `env` contains only provider-allowlisted string values; `expiresAt` is a positive safe-integer epoch-millisecond expiry or `null`. The service holds derived auth/env only in memory, with no credential-store mutation or persistence; abort, stop and disposal clear and fence the binding. This is not a public credential-upload API. <!-- @impl: host/src/operator-pi-auth.ts::OperatorPiAuthBinding --> <!-- @impl: host/src/operator-pi-http.ts::OperatorPiHttpController -->

A task response may include safe `authFailure: { code: "PI_LOGIN_REQUIRED", reason: "missing" | "expired" | "rejected", provider }`. When the controller catches that typed failure, it returns `409 { error, authFailure }`, where `error` is the fixed recovery instruction: open Pi, run `/login` or update the API key, wait for successful R2 synchronization, then explicitly retry. This envelope has no top-level `code` and is distinct from `409 { error, code: "PI_OPERATION_CONFLICT" }`; neither response authorizes replay of an uncertain effect. Only closed authentication metadata is returned, not credentials or raw provider errors. [REQ-OPERATOR-218](../../sdd/spec/operators.md#req-operator-218-dispatcher-authentication-receipts-and-settlement) owns exact receipt settlement. <!-- @impl: host/src/operator-pi-auth.ts::safePiAuthFailure --> <!-- @impl: host/src/operator-pi-auth.ts::PI_LOGIN_RECOVERY --> <!-- @impl: host/src/operator-pi-http.ts::OperatorPiHttpController -->

Unsupported methods return `405 METHOD_NOT_ALLOWED`; unknown paths under the prefix return `404 PI_ROUTE_NOT_FOUND`. Task intent is persisted before SDK submission. The service does not replace a missing conversation or automatically replay an uncertain effect. <!-- @impl: host/src/operator-pi-http.ts::OperatorPiHttpController --> <!-- @impl: host/src/operator-pi-service.ts::createOperatorPiService -->

### Explicit operator output sync <!-- @impl: host/src/operator-sync-http.ts::OperatorSyncHttpController -->

| Method | Private host path | Request | Success response | Errors |
|---|---|---|---|---|
| POST | `/internal/bisync-trigger` | Scoped operator Sync now body `{ operationId, requestDigest, files }`; at most 128 unique canonical paths beneath `~/Operators` and 8 MiB total, each with exact `path`, `size`, and lowercase SHA-256 | `200` with a persisted version-1 receipt: an exact retained repeat may return `status: "uploaded"` or `status: "failed"`; only `uploaded` establishes that every declared file and the private final manifest were uploaded; an uncertain remote outcome returns `202 { status: "unknown", code: "SYNC_OUTCOME_UNKNOWN" }` | `400 SYNC_REQUEST_INVALID`; `403 SYNC_AUTHORITY_EXPIRED`; `409 SYNC_CONFLICT`, `SYNC_OUTPUT_NOT_FOUND`, or `SYNC_OUTPUT_MISMATCH`; `413 REQUEST_TOO_LARGE`; `500 SYNC_OPERATION_FAILED`; `503 SYNC_STATE_FAILED` |
| POST | `/internal/operator/sync/inspect` | Exactly `{ paths }`, containing 1–128 unique canonical paths and at most 64 KiB of JSON | `200 { files }`, with each fixed-root `~/Operators` file represented by path, size and SHA-256; aggregate bytes are bounded to 8 MiB | `400 SYNC_REQUEST_INVALID`; `409 SYNC_OUTPUT_NOT_FOUND` or `SYNC_OUTPUT_MISMATCH`; `413 REQUEST_TOO_LARGE`; `500 SYNC_OPERATION_FAILED`; `503 SYNC_STATE_FAILED` |
| GET | `/internal/operator/sync/operations/:operationId` | No query parameters; a request body up to 64 KiB is ignored | `200` with the current credential-free receipt | `400 SYNC_REQUEST_INVALID` for query parameters; `404 SYNC_NOT_FOUND`; `413 REQUEST_TOO_LARGE` for a larger body |

Inspection and upload read declared files from the fixed `~/Operators` root set by the host. [Host startup wiring](../../host/src/server.ts#L277-L279) supplies it; the sync service enforces the configured root. <!-- @impl: host/src/operator-sync-service.ts::createOperatorSyncService --> File reads reject final-file symlinks and require canonical-root and opened-descriptor containment. Intermediate directory links may resolve within that same root; cross-root escapes are forbidden. <!-- @impl: host/src/operator-sync-io.ts::OwnedOperatorSyncFiles --> [REQ-OPERATOR-023](../../sdd/spec/operators.md#req-operator-023-explicit-operator-synchronization) AC1–3.

Inspection returns bounded size/digest identity without persisting or uploading. <!-- @impl: host/src/operator-sync-io.ts::OwnedOperatorSyncFiles --> [Inspection call](../../host/src/operator-sync-service.ts#L59-L63). Upload checks the declared identity and mirrors files beneath R2 `Operators/**`. The private parent-selected `.codeflare/operators/<activity>/<operation>/` prefix receives `manifest.json` only after every declared file upload. <!-- @impl: host/src/operator-sync.ts::OperatorSyncService -->

Exact retained uploaded or failed repeats return their receipt without replay; clients must inspect `status`, not treat HTTP 200 alone as upload proof. Changed repeats conflict, and a pre-existing nonterminal receipt is fenced as unknown rather than replayed. Restricted sessions use `/internal/bisync-trigger` for this scoped Sync now contract; only `/internal/final-sync` remains denied with `403 OPERATOR_BISYNC_DENIED`. <!-- @impl: host/src/operator-sync-http.ts::OperatorSyncHttpController --> <!-- @impl: host/src/operator-sync.ts::OperatorSyncService --> <!-- @impl: host/src/request-router.ts::createRequestHandler -->

## Terminal

| Method | Path | Auth | Implements | Description |
|--------|----------|------|------------|-------------|
| WS | `/api/terminal/:compoundId/ws` | Session cookie | [REQ-TERM-002](../../sdd/spec/terminal.md#req-term-002-websocket-connection-to-container-pty) AC1–3/AC5–7, [REQ-SESSION-012](../../sdd/spec/session-lifecycle.md#req-session-012-transport-retry-never-invents-lifecycle-state) AC1–2/AC4/AC7, [REQ-TERM-019](../../sdd/spec/terminal.md#req-term-019-terminal-websocket-control-frames-and-protocol-guards) AC1, [REQ-TERM-016](../../sdd/spec/terminal.md#req-term-016-terminal-pane-reconnect-and-resize-authority) AC2/AC4–5 | Terminal WebSocket (`sessionId-1..6` for classic; `sessionId-1` only for Herdr after session lookup); raw terminal input/output plus JSON control frames for resize authority (`focus`, `resize`) and terminal restore. Focus claims are cleared when a pane loses focus before open. |
| GET | `/api/terminal/:sessionId/status` | Session cookie | [REQ-SESSION-015](../../sdd/spec/session-lifecycle.md#req-session-015-container-port-readiness-gating-with-pre-warm-pre-condition) (startup context only) | Read owned D1 state and probe existing compute. JSON can include `terminalServerReady`, `ptyActive` and a legacy `wsUrl`; use the compound URL above for upgrades. <!-- @impl: src/routes/terminal.ts::app.get --> |

The status GET and the upgrade do not report not-ready in the same way. A failed upgrade can translate an upstream HTTP `503` to WebSocket close `1013`; the upgrade also has a separate lifecycle close `4503`. <!-- @impl: src/routes/terminal.ts::handleWebSocketUpgrade -->

**Terminal mode contract:** `PATCH /api/preferences` accepts optional `herdrEnabled`; omitting it preserves the current preference, while a missing stored preference makes newly created sessions classic. `POST /api/sessions` does not accept terminal mode and stamps it server-side. Session responses expose resolved `terminalMode`; missing or invalid stored values resolve `classic`. Classic authorizes terminal IDs `1` through `6`; Herdr authorizes only `1` after authenticated session lookup. <!-- @impl: src/routes/preferences.ts::mergePreferences --> <!-- @impl: src/routes/session/crud.ts::toWorkspaceApiSession --> <!-- @impl: src/types.ts::resolveTerminalMode -->

**Enterprise reconnect authority:** After session ownership, lifecycle, readiness and rate-limit gates, terminal reconnect refreshes the sealed current-human credential without compute restart. Invalid human context revokes only the same-generation credential, not the immutable principal; failed revocation rejects reconnect with close code `1011`. Native provider requests independently require bound-session authority, current Administration permission and generation/shutdown checks, not a browser-derived lease, under [REQ-ENTERPRISE-090](../../sdd/spec/models-and-routing.md#req-enterprise-090-native-pi-forwarding-under-current-administration-permission). <!-- @impl: src/routes/terminal.ts::handleWebSocketUpgrade -->

**Terminal frame contract:** Client→server sends raw PTY input or JSON control frames `{type:"focus"}`, `{type:"resize", cols, rows}`, or `{type:"kill"}`. Server→client sends raw PTY output or JSON frames `{type:"restore", state}` and `{type:"process-name", terminalId, processName}`. <!-- @impl: host/src/terminal-ws.ts::attachTerminalConnectionHandler --> <!-- @impl: host/src/session.ts::attach --> <!-- @impl: host/src/session.ts::start -->

**IDE attach-only variant:** Add `attachGeneration=<generation>` to the terminal 1 WebSocket URL for an eligible running Code session. It requires the same-origin session owner, current generation, and live primary Pi writer. It refuses unavailable or retired writers and neither creates nor kills a PTY. Binary frames carry UTF-8 terminal input and output; text frames carry JSON controls, including restore. The process-exit notice is display output, not a JSON control: binary for IDE attachments and text for ordinary clients. Attach-only clients cannot use `kill`. [REQ-IDE-065](../../sdd/spec/browser-ide.md#req-ide-065-attach-ide-to-the-running-code-terminal). <!-- @impl: src/routes/terminal.ts::handleWebSocketUpgrade --> <!-- @impl: host/src/terminal-ws.ts::attachTerminalConnectionHandler --> <!-- @impl: host/src/session.ts::start -->

## Vault

The in-container SilverBullet editor is reached through the Worker proxy. Under [REQ-VAULT-021](../../sdd/spec/vault.md#req-vault-021-bucket-stable-vault-url-and-bucket-derived-key) the SilverBullet app is served under a **bucket-stable** path `/api/vault/<token>/` (token = opaque 32-hex `SHA-256(salt+bucketName)`, no PII), so the IndexedDB names persist across sessions; the session-keyed `/api/vault/:sid/` path is an entry that sets `cf_vault_sid` and 302-redirects to the token path.

| Method | Path | Auth | Implements | Description |
|--------|----------|------|------------|-------------|
| GET | `/api/vault/:sid/` | Session cookie | [REQ-VAULT-021](../../sdd/spec/vault.md#req-vault-021-bucket-stable-vault-url-and-bucket-derived-key) AC2 | Authorized tier-gated entry sets HttpOnly `cf_vault_sid`, then redirects (`302`) to the bucket path. Session ownership and health apply on the next proxy request. Valid entries receive Vault framing headers; parser errors retain defaults. |
| GET | `/api/vault/:sid/status` | Session cookie | [REQ-VAULT-018](../../sdd/spec/vault.md#req-vault-018-vault-control-gating-and-on-demand-prewarm-trigger) AC2 | Probe includes `vaultReady`, `session`, `containerRunning` and branch-dependent `url` or `bucketMigrating`. Default CSP and `X-Frame-Options: DENY` apply. |
| GET / WS | `/api/vault/<token>/*` | Session auth plus `cf_vault_sid` routing cookie | [REQ-VAULT-005](../../sdd/spec/vault.md#req-vault-005-worker-proxy-exposes-the-in-container-vault-editor) AC3–5/AC7, [REQ-VAULT-021](../../sdd/spec/vault.md#req-vault-021-bucket-stable-vault-url-and-bucket-derived-key) AC1–4, [REQ-VAULT-013](../../sdd/spec/vault.md#req-vault-013-silverbullet-subpath-adapter) AC1, [REQ-SEC-008](../../sdd/spec/security.md#req-sec-008-security-headers-on-every-response) AC2/AC4 | Rewrite `<base href>` to the bucket path. Handled HTTP sets `Content-Security-Policy: frame-ancestors 'self'` and `X-Frame-Options: SAMEORIGIN`, not default script/style CSP. `101` bypasses the wrapper. Normal WS limit: 30/user/60s shared with terminal and Browser IDE. |
| GET | `/api/vault/<token>/service_worker.js` | None on exact service-worker script request | [REQ-VAULT-017](../../sdd/spec/vault.md#req-vault-017-silverbullet-native-service-worker) AC1–4 | Exact GET with `Service-Worker: script` serves the native worker regardless of cookies. `X-Codeflare-Vault-Worker` is the served script’s SHA-256. <!-- @impl: src/routes/vault/index.ts::handleVaultRequest --> |
| GET | `/api/vault/<token>/.codeflare-bootstrap` | Session auth plus `cf_vault_sid` routing cookie | [REQ-VAULT-024](../../sdd/spec/vault.md#req-vault-024-vault-bootstrap-hop-key-arming-and-service-worker-retention) AC1–2/AC7, [REQ-VAULT-021](../../sdd/spec/vault.md#req-vault-021-bucket-stable-vault-url-and-bucket-derived-key) AC5 | Bootstrap HTML hands the bucket key to the canonical worker. The browser sets `codeflare_vault_bootstrap` and redirects only after key acknowledgement and successful browser persistence. |
| GET | `/api/vault/<token>/.vault-key` | Session auth plus `cf_vault_sid` routing cookie | [REQ-VAULT-024](../../sdd/spec/vault.md#req-vault-024-vault-bootstrap-hop-key-arming-and-service-worker-retention) AC5, [REQ-VAULT-021](../../sdd/spec/vault.md#req-vault-021-bucket-stable-vault-url-and-bucket-derived-key) AC5 | No-store `{ key }` supplies the bucket HKDF key. The worker fetches for in-memory recovery; missing memory is not a server precondition. |

## Browser IDE

The in-container code-server runtime (full Code OSS editor) is reached through the Worker proxy. Unlike the Vault, the IDE is **session-keyed** ([REQ-IDE-002](../../sdd/spec/browser-ide.md#req-ide-002-session-isolated-ide-not-bucket-stable)): the browser and Worker retain `/api/vscode/<sessionId>/`, while the trusted host strips only that exact session prefix before forwarding HTTP or WebSocket traffic to loopback code-server. Canonical forwarded host/protocol identity preserves Origin enforcement. Public `folder`, `workspace`, and `ew` selectors are rejected at Worker and host boundaries; the private root hop selects `/home/user/workspace`, and the successful root response projects its equivalent fixed `folderUri` into Code OSS while the browser location remains clean.

The sessionId in the URL is the sole container selector under [REQ-IDE-002](../../sdd/spec/browser-ide.md#req-ide-002-session-isolated-ide-not-bucket-stable); there is no bucket-stable serving path. A bounded per-user UI snapshot is storage state, not a route selector.

| Method | Path | Auth | Implements | Description |
|--------|----------|------|------------|-------------|
| HTTP proxy / WS | `/api/vscode/<sessionId>/*` | Session cookie (shared vault auth chain) | [REQ-IDE-001](../../sdd/spec/browser-ide.md#req-ide-001-per-session-browser-ide-served-through-the-worker-proxy), [REQ-IDE-002](../../sdd/spec/browser-ide.md#req-ide-002-session-isolated-ide-not-bucket-stable), [REQ-IDE-003](../../sdd/spec/browser-ide.md#req-ide-003-ide-lifecycle-and-availability), [REQ-IDE-012](../../sdd/spec/browser-ide.md#req-ide-012-fixed-clean-browser-ide-workspace-selection), [REQ-IDE-015](../../sdd/spec/browser-ide.md#req-ide-015-clean-browser-ide-url-and-private-workspace-selection), [REQ-IDE-035](../../sdd/spec/browser-ide.md#req-ide-035-canonical-browser-ide-workspace-projection) | Before Hono, the session-keyed proxy forwards editor HTTP methods and WebSocket upgrades, except for the Worker-only recovery document below. Worker retains the external path; host strips only the exact session prefix. The normal upgrade allowance is 30 per user per 60 seconds, shared with terminal and Vault. |
| GET | `/api/vscode/<sessionId>/_codeflare-standalone` | Existing IDE authentication, tier and session ownership checks | [REQ-IDE-067](../../sdd/spec/browser-ide.md#req-ide-067-live-pi-attachment-selection-in-the-browser-ide) | Browser recovery uses a query-free GET without an upgrade and requires `Sec-Fetch-Site: same-origin`. The Worker serves no-store HTML that attempts to clear this tab’s previous Pi selection and replace the location with the ordinary editor. It does not contact the container. See [Browser IDE proxy boundary](security.md#browser-ide-proxy-boundary). <!-- @impl: src/routes/vscode.ts::handleVscodeRequest --> |

**Error responses:**

- Public `folder`, `workspace`, or `ew` selector → 400 `VSCODE_WORKSPACE_SELECTOR_FORBIDDEN` before container/code-server access.
- Missing, duplicate, malformed, compressed, or oversized pinned root workbench configuration → 502 `VSCODE_WORKBENCH_CONFIGURATION_INVALID` instead of an empty editor window.
- Malformed sessionId → 400 `INVALID_SESSION` (`src/routes/vscode-validation.ts`); unowned session → 404 `SESSION_NOT_FOUND` and stopped session → 503 `CONTAINER_STOPPED` (`src/routes/vault/access.ts::assertSessionOwnership`, shared with the vault auth chain).
- Non-advanced session → 409 for HTTP (host-layer HTML page, the IDE is not enabled for the session mode) and a refused upgrade for WebSocket ([REQ-IDE-003](../../sdd/spec/browser-ide.md#req-ide-003-ide-lifecycle-and-availability) AC7).
- Unhealthy container → 503 `CONTAINER_NOT_READY` for a WebSocket upgrade; a navigable request instead gets an auto-refreshing HTML page, because the IDE opens in a bare tab where a JSON body renders as raw text (`src/routes/vscode.ts::warmingPage`).
- That page refreshes every 3 s and gives up with 504 once the wait passes 120 s (`WARM_GIVE_UP_MS`, `WARM_REFRESH_SECONDS`).
- The Worker is stateless, so the episode start rides in a `cf_since` query parameter and the page measures elapsed time against it. A client-forged future value is ignored (`src/routes/vscode.ts::warmStartedAt`).
- Once the container answers, the Worker redirects `cf_since` back out of the tab's URL, so a later cold start is not born already expired (`src/routes/vscode.ts::redirectAwayFromWarmParam`).
- code-server still lazy-starting (container healthy, editor not yet bound) → the host serves its own 503 auto-refreshing HTML warming page with no JSON `code`, which likewise stops refreshing and returns 504 after 120 s (`host/src/vscode-proxy.ts::vscodeWarmingResponse`, `VSCODE_WARMING_GIVE_UP_MS`).

The pre-Hono parser’s `400` keeps default security headers. Ordinary handled non-`101` responses use `Content-Security-Policy: frame-ancestors 'self'` and `X-Frame-Options: SAMEORIGIN` instead of the restrictive default script/style CSP. Successful standalone recovery keeps its nonce-restricted CSP and denies framing (`frame-ancestors 'none'` and `X-Frame-Options: DENY`). Successful `101` upgrades bypass the header wrapper. See [REQ-SEC-019](../../sdd/spec/security.md#req-sec-019-per-endpoint-rate-limit-policy) for the shared rate limit. <!-- @impl: src/index.ts::dispatch -->

## User Management

When the Enterprise binding is set, GET/PUT/DELETE/PATCH under `/api/users` return 403 without mutation; Cloudflare Access owns user administration ([REQ-ENTERPRISE-308](../../sdd/spec/security.md#req-enterprise-308-enterprise-administration-route-boundary) AC1). Billing checkout, portal and switch reject before their route-specific limiters; billing status returns empty/disabled state without Stripe ([REQ-ENTERPRISE-307](../../sdd/spec/security.md#req-enterprise-307-enterprise-stripe-route-boundary) AC1–2).

POST `/api/auth/subscribe` and `/api/auth/request-access` likewise return 403 before their specific limiters and send no email. `PATCH /api/preferences` is the explicit exception: Enterprise bypasses the SaaS advanced-mode entitlement gate, permits Pro selection and forces effective Pro regardless of stored mode ([REQ-ENTERPRISE-009](../../sdd/spec/security.md#req-enterprise-009-enterprise-backend-route-hardening)).

| Method | Path | Auth | Implements | Description |
|--------|----------|------|------------|-------------|
| GET | `/api/user` | Mode-aware active-user auth | [REQ-AUTH-019](../../sdd/spec/authentication.md#req-auth-019-user-identity-and-account-status-api) AC1/AC7, [REQ-ENTERPRISE-003](../../sdd/spec/agents.md#req-enterprise-003-agent-allowlist-in-enterprise-mode) AC4 (creation UI context), [REQ-AGENT-123](../../sdd/spec/agents.md#req-agent-123-installed-agent-runtime-availability) AC3 | Authenticated user info (includes `onboardingActive`, optional `onboardingComplete`, `allowedAgents` — the build-installed, policy-filtered creation set) |
| POST | `/api/user/onboarding-complete` | Mode-aware active-user auth; CSRF on writes | [REQ-AUTH-019](../../sdd/spec/authentication.md#req-auth-019-user-identity-and-account-status-api) AC2 | Save Guided Setup completion for the verified identity separately from access records. This cannot grant access or reverse an administrator’s changes. |
| GET | `/api/user/r2-status` | Mode-aware active-user auth | [REQ-AUTH-019](../../sdd/spec/authentication.md#req-auth-019-user-identity-and-account-status-api) AC3 | Report cached R2 credential presence, not provider validity. |
| POST | `/api/user/ensure-r2-token` | Mode-aware active-user auth; CSRF on writes | [REQ-AUTH-019](../../sdd/spec/authentication.md#req-auth-019-user-identity-and-account-status-api) AC4, AC6 | Ensure a scoped R2 token for the current user (rate limited). |
| GET | `/api/users` | Session cookie (admin-only routes require admin role) | [REQ-AUTH-005](../../sdd/spec/authentication.md#req-auth-005-three-tier-authorization-middleware) AC3, [REQ-ENTERPRISE-308](../../sdd/spec/security.md#req-enterprise-308-enterprise-administration-route-boundary) AC1/AC3, [REQ-AUTH-023](../../sdd/spec/authentication.md#req-auth-023-admin-user-browsing-and-mode-specific-controls) AC1/AC3 (consumer context) | Return `{ users, maxUsers }` to the authenticated administrator. |
| DELETE | `/api/users/:email` | Session cookie (admin-only routes require admin role) | [REQ-AUTH-026](../../sdd/spec/authentication.md#req-auth-026-admin-user-offboarding) AC1–4, [REQ-ENTERPRISE-308](../../sdd/spec/security.md#req-enterprise-308-enterprise-administration-route-boundary) AC1 | Offboard the named user; not merely an allowlist removal. |
| PATCH | `/api/users/:email` | Session cookie (admin-only routes require admin role) | [REQ-AUTH-018](../../sdd/spec/authentication.md#req-auth-018-user-management-admin-panel) AC1–2, [REQ-AUTH-023](../../sdd/spec/authentication.md#req-auth-023-admin-user-browsing-and-mode-specific-controls) AC4, [REQ-ENTERPRISE-308](../../sdd/spec/security.md#req-enterprise-308-enterprise-administration-route-boundary) AC1 | SaaS/onboarding only. Requires `subscriptionTier` or legacy `accessTier`; omitted `subscribedMode` defaults to `default`. Preserves `role`. |

In SaaS mode, `GET /api/user` also projects optional `allowedModes` (`default` and/or `advanced`) from the canonical billing-effective configured tier. Settings uses this list rather than `subscribedMode`; an older response omitting availability does not grant non-admin Pro access. Preference-save and Start authorization remain server-side ([REQ-SUB-014](../../sdd/spec/subscription.md#req-sub-014-session-mode-gating-by-tier) AC6).

`GET /api/user` also exposes `downloadsDisabled`; Storage Panel controls remain visible and tappable in their blocked styling, and interactions show the administrator-disabled notice instead of fetching ([REQ-ENTERPRISE-019](../../sdd/spec/storage.md#req-enterprise-019-view-only-storage-download-disable) AC2).

For `GET /api/user`, current workers return `allowedAgents`. During a rolling upgrade, a successful response from an older worker may omit this optional field; the UI then hydrates the deployment-mode legacy catalog rather than remaining in its pre-hydration state ([REQ-AGENT-124](../../sdd/spec/agents.md#req-agent-124-agent-choice-profile-hydration)).

## Notifications

| Method | Path | Auth | Implements | Description |
|--------|------|------|------------|-------------|
| GET | `/api/notifications/config` | Mode-aware active-user auth | [REQ-TERM-025](../../sdd/spec/terminal.md#req-term-025-per-device-notification-enrollment), [REQ-SEC-023](../../sdd/spec/security.md#req-sec-023-agent-notification-capability-boundaries) | Return only the public VAPID enrollment key; `503` when notification delivery is not configured. |
| POST | `/api/notifications/subscription` | Mode-aware active-user auth | [REQ-TERM-025](../../sdd/spec/terminal.md#req-term-025-per-device-notification-enrollment), [REQ-SEC-023](../../sdd/spec/security.md#req-sec-023-agent-notification-capability-boundaries) | Validate and register one Push subscription for the authenticated user; returns `{ success: true }`. |
| DELETE | `/api/notifications/subscription` | Mode-aware active-user auth | [REQ-TERM-025](../../sdd/spec/terminal.md#req-term-025-per-device-notification-enrollment), [REQ-SEC-023](../../sdd/spec/security.md#req-sec-023-agent-notification-capability-boundaries) | Validate an endpoint and remove that authenticated user's matching enrollment; returns `{ success: true }`. |

## Auth (SaaS Mode)

| Method | Path | Auth | Implements | Description |
|--------|----------|------|------------|-------------|
| GET | `/api/auth/providers` | Public | Source-only lookup | Return `{ providers }` from configured IdP KV state, or an empty list. The login chooser uses the separate `/public/auth/providers` endpoint. <!-- @impl: src/routes/auth.ts::app.get('/providers', --> |
| GET | `/api/auth/status` | Verified identity; active tier not required | [REQ-AUTH-005](../../sdd/spec/authentication.md#req-auth-005-three-tier-authorization-middleware) AC1 (identity), [REQ-SUB-012](../../sdd/spec/subscription.md#req-sub-012-billing-status-enforcement-effective-tier) AC1–5/AC7 (effective tier) | Auth status (tier, email, role, turnstile key, session/billing state) |
| GET | `/api/auth/tiers` | Verified identity; active tier not required | [REQ-SUB-009](../../sdd/spec/subscription.md#req-sub-009-admin-configurable-tiers-via-management-panel) AC3–4 (configuration), [REQ-SUB-011](../../sdd/spec/subscription.md#req-sub-011-graceful-degradation-without-stripe) AC5, [REQ-SUB-020](../../sdd/spec/subscription.md#req-sub-020-multi-currency-pricing) AC2, [REQ-SETUP-009](../../sdd/spec/setup.md#req-setup-009-subscribe-page-with-tier-selection) AC1 (consumer) | Identity-gated tier offer, distinct from the anonymous catalog. |
| GET | `/api/auth/onboarding-config` | Verified identity; active tier not required | Source-only | Return `{ active: true, turnstileSiteKey }` for authenticated onboarding. No dedicated response AC. <!-- @impl: src/routes/auth.ts::app --> |
| POST | `/api/auth/subscribe` | Verified identity; active tier not required | [REQ-SUB-003](../../sdd/spec/subscription.md#req-sub-003-free-tier-requires-no-payment) AC1/AC3–4, [REQ-SUB-011](../../sdd/spec/subscription.md#req-sub-011-graceful-degradation-without-stripe) AC1–2, [REQ-SEC-015](../../sdd/spec/security.md#req-sec-015-blocked-user-cannot-self-upgrade-subscription) AC1, [REQ-ENTERPRISE-009](../../sdd/spec/security.md#req-enterprise-009-enterprise-backend-route-hardening) AC1 | Direct activation, not Stripe checkout (3/minute). |
| POST | `/api/auth/request-access` | Verified identity; active tier not required | [REQ-AUTH-006](../../sdd/spec/authentication.md#req-auth-006-user-email-normalized) (normalization context), [REQ-SEC-007](../../sdd/spec/security.md#req-sec-007-rate-limiting-infrastructure), [REQ-SEC-019](../../sdd/spec/security.md#req-sec-019-per-endpoint-rate-limit-policy) AC3, [REQ-ENTERPRISE-009](../../sdd/spec/security.md#req-enterprise-009-enterprise-backend-route-hardening) AC1 | First requests require Turnstile; an already recorded request does not notify twice. Active or blocked users are refused (3/hour). |
| POST | `/api/auth/contact-team` | Verified identity; active tier not required | [REQ-SUB-017](../../sdd/spec/subscription.md#req-sub-017-enterprise-tier-contact-flow), [REQ-SEC-007](../../sdd/spec/security.md#req-sec-007-rate-limiting-infrastructure) | Deliver an enterprise-tier inquiry email (rate-limited 1/hr). Returns `200 { success: true }` only after provider acceptance; provider rejection, missing configuration, or network failure returns retryable `503 { success: false, error }`. |

## Usage

| Method | Path | Auth | Implements | Description |
|--------|----------|------|------------|-------------|
| GET | `/api/usage` | Mode-aware active-user auth | [REQ-SUB-022](../../sdd/spec/subscription.md#req-sub-022-cross-mode-personal-usage-data) AC2–3/AC5, [REQ-SUB-033](../../sdd/spec/subscription.md#req-sub-033-usage-dashboard-page) (dashboard consumption context) | Current user's real-time usage (Timekeeper DO with KV fallback). `monthlyQuotaSeconds` is the resolved tier's configured `monthlySeconds` when `SAAS_MODE` is active, otherwise `null`. Enterprise defaults normally yield `null`, but combined SaaS/Enterprise flags with a retained finite unlimited-tier configuration can expose a finite value; this field is not proof of quota enforcement. |

## Admin

| Method | Path | Auth | Implements | Description |
|--------|----------|------|------------|-------------|
| GET | `/api/admin/tiers` | Admin role | [REQ-SUB-009](../../sdd/spec/subscription.md#req-sub-009-admin-configurable-tiers-via-management-panel), [REQ-ENTERPRISE-308](../../sdd/spec/security.md#req-enterprise-308-enterprise-administration-route-boundary) AC2 | Get current tier config (admin only) |
| PUT | `/api/admin/tiers` | Admin role | [REQ-SUB-009](../../sdd/spec/subscription.md#req-sub-009-admin-configurable-tiers-via-management-panel), [REQ-ENTERPRISE-308](../../sdd/spec/security.md#req-enterprise-308-enterprise-administration-route-boundary) AC2 | Update tier config (admin only, 8-tier array) |
| GET | `/api/admin/configuration` | Admin role | [REQ-SETUP-017](../../sdd/spec/setup.md#req-setup-017-mode-aware-administration-configuration-read), [REQ-SETUP-027](../../sdd/spec/setup.md#req-setup-027-native-target-configuration-projection) | Read mode-gated Environment values, revision, active run, sanitized latest summaries, and sanitized native targets for the applicable Enterprise AI-routing section. Absent or malformed native-target storage yields an empty projection; unreadable storage fails the request. |
| GET | `/api/admin/configuration/branding` | Admin role | [REQ-SETUP-038](../../sdd/spec/setup.md#req-setup-038-personal-appearance-policy), [REQ-SETUP-032](../../sdd/spec/setup.md#req-setup-032-deployment-branding), [REQ-SETUP-035](../../sdd/spec/setup.md#req-setup-035-dashboard-tips-default-and-reset), [REQ-SETUP-036](../../sdd/spec/setup.md#req-setup-036-deployment-ui-scale) | Current `title`, `fontFamily`, numeric `uiScale` (default 90), `accentColor`, `iconVersion` and read-only `tipsRevision`. Both booleans start false: `tipsDefault` and `allowPersonalOverrides` (one switch for accent, font and scale). Empty strings indicate text and icon defaults. |
| PUT | `/api/admin/configuration/branding` | Admin role | [REQ-SETUP-038](../../sdd/spec/setup.md#req-setup-038-personal-appearance-policy), [REQ-SETUP-032](../../sdd/spec/setup.md#req-setup-032-deployment-branding), [REQ-SETUP-035](../../sdd/spec/setup.md#req-setup-035-dashboard-tips-default-and-reset), [REQ-SETUP-036](../../sdd/spec/setup.md#req-setup-036-deployment-ui-scale) | Optional: `title`, [`fontFamily`](#branding-font-ids), `accentColor`, numeric `uiScale` (80/90/100/110/120), boolean `tipsDefault` and `allowPersonalOverrides`, or `icon` (96×96 PNG data URL, ≤64 KiB decoded). Invalid scales reject edits. Preserves omitted fields and personal choices. `""` clears string fields. JSON ≤88 KiB. Returns metadata. |
| POST | `/api/admin/configuration/branding/reset-tips` | Admin role | [REQ-SETUP-035](../../sdd/spec/setup.md#req-setup-035-dashboard-tips-default-and-reset) | Send only JSON `{"confirm":true}`. Advances `tipsRevision`, invalidating previous dashboard tips choices without changing the saved default. Returns updated branding. |
| GET | `/api/branding/icon/:version` | Active user | [REQ-SETUP-032](../../sdd/spec/setup.md#req-setup-032-deployment-branding) | Current normalized PNG by SHA-256, privately cacheable. |
| GET | `/branding/:version/:size.png` | Install asset after setup | [REQ-SETUP-033](../../sdd/spec/setup.md#req-setup-033-installed-mobile-branding) | Current install artwork at 192 or 512 px. Immutable URL referenced by `/manifest.webmanifest` and the Apple touch link. |
| GET | `/api/admin/configuration/mcp-portals` | Admin role | [REQ-AGENT-227](../../sdd/spec/mcp.md#req-agent-227-instance-administration-and-pi-use-of-mcp-portals) | Read this instance's named HTTPS MCP portal array; unset configuration is `[]`. <!-- @impl: src/routes/admin/configuration.ts::app --> |
| PUT | `/api/admin/configuration/mcp-portals` | Admin role | [REQ-AGENT-227](../../sdd/spec/mcp.md#req-agent-227-instance-administration-and-pi-use-of-mcp-portals) | Validate and persist `[{name,url}]`, returning saved values. Invalid input returns 400 without writes; no secret fields, provisioning, authentication or session restart. <!-- @impl: src/routes/admin/configuration.ts::app --> |
| GET | `/api/mcp-portals` | Authenticated active owner | [REQ-AGENT-251](../../sdd/spec/mcp.md#req-agent-251-owner-bound-mcp-settings-return-and-status) AC3–4, [REQ-AGENT-226](../../sdd/spec/mcp.md#req-agent-226-worker-owned-mcp-portal-authorization) (grant context) | `{portals:[{name,url,connected}]}` only; no credentials. Connected means a matching locally unexpired or refreshable grant, not live upstream authorization. <!-- @impl: src/routes/mcp-oauth.ts::createMcpPortalApiRoutes --> |
| GET | `/auth/mcp/client-metadata` | Public authorization-server metadata read | [REQ-AGENT-226](../../sdd/spec/mcp.md#req-agent-226-worker-owned-mcp-portal-authorization) (OAuth context, response shape is source-owned) | Serve the fixed client metadata only on the selected public HTTPS origin. No issuer, owner identity, credentials or grant status. <!-- @impl: src/routes/mcp-oauth.ts::createMcpOAuthRoutes --> |
| GET | `/auth/mcp/connect/:name` | Browser owner | [REQ-AGENT-226](../../sdd/spec/mcp.md#req-agent-226-worker-owned-mcp-portal-authorization) | Standard portal OAuth/PKCE navigation for the exact configured resource; no compute/session dependency. <!-- @impl: src/routes/mcp-oauth.ts::createMcpOAuthRoutes --> |
| GET | `/auth/mcp/callback` | Same authenticated owner | [REQ-AGENT-226](../../sdd/spec/mcp.md#req-agent-226-worker-owned-mcp-portal-authorization), [REQ-AGENT-251](../../sdd/spec/mcp.md#req-agent-251-owner-bound-mcp-settings-return-and-status) AC4 | Server-side code exchange into encrypted owner-DO state; validates state/owner/instance/issuer/resource/configuration/expiry and atomically fences publication. Fixed `303` to clean `/app/?mcp=connected` or `mcp=reconnect` completion with no-store/no-referrer. Codes never reach Pi. <!-- @impl: src/routes/mcp-oauth.ts::createMcpOAuthRoutes --> |
| POST | `/api/mcp-portals/:name/recover` | Authenticated active owner, same-origin mutation | [REQ-AGENT-226](../../sdd/spec/mcp.md#req-agent-226-worker-owned-mcp-portal-authorization) | `{authorize:boolean}` reuses/refreshes an existing bound grant. Returns `state: ready`, `ineligible`, `unavailable`, or `authorization` with the existing PKCE browser URL; never tokens. `authorize:false` suppresses browser authorization. New, changed or disconnected grants cannot auto-connect; transient failures do not authorize. <!-- @impl: src/routes/mcp-oauth.ts::createMcpPortalApiRoutes --> |
| POST | `/api/mcp-portals/:name/disconnect` | Authenticated owner, existing CSRF gate and same-origin | [REQ-AGENT-226](../../sdd/spec/mcp.md#req-agent-226-worker-owned-mcp-portal-authorization) | Disconnect selected owner/portal locally, with supported best-effort provider revocation; never clears GitHub/Cloudflare credentials. <!-- @impl: src/routes/mcp-oauth.ts::createMcpPortalApiRoutes --> |
| POST | `/api/admin/configuration-previews` | Admin role | [REQ-SETUP-018](../../sdd/spec/setup.md#req-setup-018-stateless-environment-preview-and-bounded-execution) | Validate one closed Environment section and return a stateless task preview |
| GET | `/api/admin/configuration-runs` | Admin role | [REQ-SETUP-029](../../sdd/spec/setup.md#req-setup-029-retained-environment-run-history) | Cursor-paginated sanitized Activity runs |
| POST | `/api/admin/configuration-runs` | Admin role | [REQ-SETUP-018](../../sdd/spec/setup.md#req-setup-018-stateless-environment-preview-and-bounded-execution), [REQ-SETUP-024](../../sdd/spec/setup.md#req-setup-024-routine-oauth-identifier-persistence), [REQ-ENTERPRISE-069](../../sdd/spec/setup.md#req-enterprise-069-dynamic-route-profile-persistence-before-access) | Start one bounded run and stream NDJSON snapshots. An empty authoritative `aiRouting` diff returns JSON `409 configuration_no_changes` before creating a run or writing configuration. Explicitly blank OAuth client IDs remove saved IDs; blank replacement secrets preserve saved secrets. |
| GET | `/api/admin/configuration-runs/:runId` | Admin role | [REQ-SETUP-029](../../sdd/spec/setup.md#req-setup-029-retained-environment-run-history) | Reconnect to one persisted run |
| GET, POST | `/api/admin/reasoning/catalog` | Admin role | [REQ-ENTERPRISE-031](../../sdd/spec/models-and-routing.md#req-enterprise-031-enterprise-pi-capability-profile-administration), [REQ-ENTERPRISE-047](../../sdd/spec/models-and-routing.md#req-enterprise-047-native-ai-gateway-provider-discovery-and-selection), [REQ-ENTERPRISE-063](../../sdd/spec/setup.md#req-enterprise-063-ai-gateway-management-url-compatibility), [REQ-ENTERPRISE-099](../../sdd/spec/setup.md#req-enterprise-099-saved-connection-routing-reconciliation) AC1–2 | Return built-in and custom profiles, compatibility notices, assignment usage, Dynamic Route names, and sanitized gateway-scoped provider presence. Dynamic Route and provider discovery report independent readiness. POST supports read-only gateway overlays or revision-checked saved-inventory reconciliation. |
| POST | `/api/admin/reasoning/native/profile-discovery` | Admin role, rate limited | [REQ-ENTERPRISE-047](../../sdd/spec/models-and-routing.md#req-enterprise-047-native-ai-gateway-provider-discovery-and-selection), [REQ-ENTERPRISE-048](../../sdd/spec/models-and-routing.md#req-enterprise-048-native-provider-capability-catalog), [REQ-ENTERPRISE-054](../../sdd/spec/setup.md#req-enterprise-054-native-target-profile-and-lifecycle-administration) AC1 | Nonlegacy transports return a Provider-default template, `Compatible, unverified`, with zero model probes or model HTTP attempts, not zero management I/O. Bounded legacy discovery can return matches, a bounded unique draft, unsupported, or inconclusive. Discovery, paid verification or explicit confirmation, and Save are separate. |
| POST | `/api/admin/reasoning/native/discover` | Admin role, rate limited | [REQ-ENTERPRISE-052](../../sdd/spec/models-and-routing.md#req-enterprise-052-native-provider-verification-and-runtime-enforcement), [REQ-ENTERPRISE-053](../../sdd/spec/models-and-routing.md#req-enterprise-053-native-target-identity-and-document), [REQ-ENTERPRISE-054](../../sdd/spec/setup.md#req-enterprise-054-native-target-profile-and-lifecycle-administration) AC2–3, [REQ-ENTERPRISE-060](../../sdd/spec/models-and-routing.md#req-enterprise-060-native-target-input-validation), [REQ-ENTERPRISE-061](../../sdd/spec/setup.md#req-enterprise-061-native-target-administration-projection), [REQ-ENTERPRISE-075](../../sdd/spec/models-and-routing.md#req-enterprise-075-provider-native-bedrock-administration-authority) AC2–4 | Verify the exact target/profile via legacy compat or eligible provider-native Bedrock probes. Other nonlegacy profiles require explicit administrator confirmation. Success returns a temporary exact-identity Save receipt, not raw provider authority. |
| GET, POST | `/api/admin/reasoning/routes/:route/inventory` | Admin role | [REQ-ENTERPRISE-033](../../sdd/spec/models-and-routing.md#req-enterprise-033-enterprise-pi-discovery-and-multi-model-evidence), [REQ-ENTERPRISE-063](../../sdd/spec/setup.md#req-enterprise-063-ai-gateway-management-url-compatibility) | Return the active route version, every reachable model leg and conditional/fallback path, sanitized evidence, common levels/mapping, `inventoryDigest`, matching saved `verification`, and warnings. POST accepts `gateway` and `backendDescriptions`. Missing route: `404`; malformed/unavailable inventory: `502`; unavailable gateway credentials: `503`. |
| POST | `/api/admin/reasoning/discover` | Admin role | [REQ-ENTERPRISE-033](../../sdd/spec/models-and-routing.md#req-enterprise-033-enterprise-pi-discovery-and-multi-model-evidence), [REQ-ENTERPRISE-035](../../sdd/spec/models-and-routing.md#req-enterprise-035-enterprise-pi-protocol-match-selection), [REQ-ENTERPRISE-037](../../sdd/spec/models-and-routing.md#req-enterprise-037-enterprise-pi-custom-profile-generation), [REQ-ENTERPRISE-063](../../sdd/spec/setup.md#req-enterprise-063-ai-gateway-management-url-compatibility), [REQ-ENTERPRISE-038](../../sdd/spec/models-and-routing.md#req-enterprise-038-enterprise-pi-selected-profile-verification) AC1, [REQ-ENTERPRISE-043](../../sdd/spec/models-and-routing.md#req-enterprise-043-enterprise-pi-verified-route-activation) AC1–2/AC7 | Discover Pi compatibility for one route using saved credentials or a transient overlay. `profileRef` selects a saved revision or exact `profileDraft`; `administratorConfirmed: true` records confirmation without probes. Without `profileRef`, discovery returns named matches or a non-persisted custom draft from compatible modes. |
| GET | `/api/admin/usage` | Admin role | [REQ-SUB-026](../../sdd/spec/subscription.md#req-sub-026-admin-organization-analytics-and-deletion-history), [REQ-SUB-029](../../sdd/spec/subscription.md#req-sub-029-bounded-organization-usage-history-presentation), [REQ-SUB-031](../../sdd/spec/subscription.md#req-sub-031-canonical-administration-usage-period-starts), [REQ-SUB-038](../../sdd/spec/subscription.md#req-sub-038-usage-report-accounting-and-availability), [REQ-SUB-039](../../sdd/spec/subscription.md#req-sub-039-usage-csv-contracts) | Organization report, comparison or custom breakdown in JSON or CSV. See [Usage queries](#usage-queries). `start` uses `YYYY-MM-DD` for days and Monday-only weeks, `YYYY-MM` for months, or `YYYY` for years; invalid values return `400`. |
| GET | `/api/admin/usage/users/:userKey` | Admin role | [REQ-SUB-026](../../sdd/spec/subscription.md#req-sub-026-admin-organization-analytics-and-deletion-history) AC1/AC4–5/AC7, [REQ-SUB-031](../../sdd/spec/subscription.md#req-sub-031-canonical-administration-usage-period-starts) AC1–4, [REQ-SUB-038](../../sdd/spec/subscription.md#req-sub-038-usage-report-accounting-and-availability) AC1–3, [REQ-SUB-041](../../sdd/spec/subscription.md#req-sub-041-individual-usage-detail) | Return one active or deleted user’s named aggregate and optional dated breakdown (JSON only). |
| POST | `/api/admin/usage-report-tests` | Admin role | [REQ-SUB-027](../../sdd/spec/subscription.md#req-sub-027-monthly-organization-usage-reports) AC5, [REQ-SUB-030](../../sdd/spec/subscription.md#req-sub-030-monthly-usage-report-schedule-periods) AC2/AC5 | Queue a current-UTC-month test dispatch (`202` pending). Disabled settings return `409 reports_disabled`; repeated dispatch identity does not add duplicate rows. |
| GET | `/api/admin/usage-report-deliveries` | Admin role | [REQ-SUB-027](../../sdd/spec/subscription.md#req-sub-027-monthly-organization-usage-reports) | Cursor-paginated scheduled and test provider-acceptance history |
| PUT | `/api/users/max-users` | Admin role | [REQ-ENTERPRISE-308](../../sdd/spec/security.md#req-enterprise-308-enterprise-administration-route-boundary) AC1 (Enterprise denial) | Set `{ maxUsers }` to a nonnegative integer (source only; no dedicated capacity-write AC). <!-- @impl: src/routes/users.ts::app.put --> |

#### Branding font IDs

Use a supported [`fontFamily` ID](../../src/lib/brand-fonts.ts). An empty string restores the built-in fonts.

- **Monospace:** `mono`, `atkinson-hyperlegible-mono`, `cascadia-code`, `cascadia-mono`, `fira-code`, `geist-mono`, `google-sans-code`, `ibm-plex-mono`, `inconsolata`, `intel-one-mono`, `kode-mono`, `martian-mono`, `noto-sans-mono`, `red-hat-mono`, `roboto-mono`, `source-code-pro`, `spline-sans-mono`, `suse-mono`, `victor-mono`.
- **Proportional:** `system`, `arial`, `atkinson-hyperlegible`, `dm-sans`, `fraunces`, `georgia`, `ibm-plex-sans`, `inter`, `libre-baskerville`, `lora`, `manrope`, `nunito-sans`, `source-sans-3`, `source-serif-4`, `space-grotesk`.

#### Usage queries

All [organization usage](../../sdd/spec/subscription.md#req-sub-026-admin-organization-analytics-and-deletion-history) endpoints require admin access. Examples:

```text
GET /api/admin/usage?view=report&period=month&start=2026-12
GET /api/admin/usage?view=compare&period=week&start=2025-12-29&sort=email&direction=asc
GET /api/admin/usage?view=breakdown&period=custom&start=2026-11-28&end=2026-12-04&format=csv
GET /api/admin/usage/users/:userKey?view=report&period=custom&start=2026-11-28&end=2026-12-04
```

Use canonical UTC starts from the [Admin](#admin) table. Only `custom` takes `end`. Its two ISO dates are inclusive, ordered and within today and the preceding 399 UTC dates. A single day is valid. <!-- @impl: src/lib/usage-periods.ts::resolvePeriod -->

Unknown or repeated fields, invalid dates, future report starts and unsupported combinations return `400`. Organization JSON rejects malformed or mismatched cursors with `400`. Organization CSV ignores the cursor. There is no timezone parameter. <!-- @impl: src/routes/admin/usage.ts::parseQuery --> <!-- @impl: src/routes/admin/usage.ts::default -->

| View | JSON history | Organization `format=csv` |
|---|---|---|
| `report` (default for custom) | Selected totals and recorded history without matrix cells | One selected row per report user, including directory-only accounts |
| `compare` (presets) | Up to 14 days, 12 weeks, 12 months or five years ending at the selection | Long file including owners recorded only in earlier columns |
| `breakdown` (custom) | Daily through 31 dates, then clipped calendar months | Long file for the recorded columns |
| Omitted (presets) | Overview’s legacy historical aggregates | Selected records only, without directory supplementation |

Only recorded points appear. See [report accounting and availability](../../sdd/spec/subscription.md#req-sub-038-usage-report-accounting-and-availability) and [CSV contracts](../../sdd/spec/subscription.md#req-sub-039-usage-csv-contracts).

- Ordering defaults to `sort=runtimeSeconds&direction=desc`. Alternatives are `email`, preset `sessionCount` and `asc`. Recorded owners precede missing ones; ties use ascending opaque keys.
- Organization JSON with a report, comparison or breakdown accepts `roster=recorded` (Analytics default) or `roster=all` (API default if omitted). Recorded rows include zeroes and, for comparisons, users recorded only in earlier columns. Detail, legacy views and downloads reject `roster`.
- JSON `limit` is 1–100 (default 50). Pass `nextCursor` as `cursor` with unchanged dates, view, roster parameter and ordering. Restart pagination if the source or roster availability changes.
- Report metadata includes `period`, `start`, optional `end`, `periodStart`, `periodEnd`, `timezone` (UTC), `inProgress`, `outsideRetention` (older than active-account coverage), `generatedAt`, `source`, `dataSince` and `historyUpdatedAt`.
- Organization reports add `sort`, `direction`, `summary`, `users`, `totalUsers`, `rosterComplete`, `nextCursor` and chronological `series`. Summary totals include `runtimeSeconds` and `activeUsers`.
- For custom `source=day`, a non-null `summary.sessionCount` means an exact stored count, including zero. Null means use `summary.daysUsed` instead. See [accounting](billing.md#historical-accounting-and-analytics).
- User fields match the leading CSV fields below, plus `daysUsed`, `sharePercent` and `cells` (seconds aligned with the series or empty for a report). Null means missing or unavailable, not zero.
- Points carry a start key, inclusive bounds, runtime, available session count and newest contributing timestamp. `partialHistory` flags a contributor first captured after the column’s start date. <!-- @impl: src/routes/admin/usage.ts::datedHistory -->
- Detail accepts a 64-character lowercase hex key. `view=report` returns the flattened owner with selection metadata and that owner’s series: recent days for Day, daily for Week and Month, monthly for Year, or custom grouping as above.
- Detail skips the directory. A missing selected record returns `404`. Report detail rejects CSV and cursors. Native detail without `view` retains JSON output even for `format=csv`.
- Directory failure sets `rosterComplete: false` in report JSON. Organization downloads (`format=csv` and `format=spend`) return `503 usage_directory_unavailable` even for recorded users only. Retry when the directory recovers. Legacy presets without `view` skip the directory.
- CSV ignores pagination. Each request reads current persisted rows, not a frozen snapshot. Storage failures return errors, not empty results.

Manual CSV uses UTF-8, CRLF, escaped quotes and spreadsheet-safe text. The filename is `codeflare-usage-{period}-{periodStart}-to-{periodEnd}-UTC.csv`, with `breakdown-` before the period for long files. Selected rows follow report order. Columns, in order: <!-- @impl: src/routes/admin/usage.ts::usageCsv --> <!-- @impl: src/lib/usage-periods.ts::csvCell -->

```text
userKey,email,accountStatus,dataSince,deletedAt,runtimeSeconds,sessionCount,historyUpdatedAt,periodType,periodStart,periodEnd,timezone,runtimeDuration,runtimeHours,daysUsed,sharePercent,sessionCountStatus,coverage,inProgress,generatedAt
```

For selected totals, use `view=report&format=spend&revision=<exportRevision>`. URL-encode the opaque `sections.usageReports.exportRevision` returned with the saved rate. Do not use the numeric settings or configuration revision: retries can share a base revision. A stale link or absent price returns `409 usage_rate_changed`. Reload Analytics before retrying. Other formats reject `revision`. See [REQ-SUB-042 AC7](../../sdd/spec/subscription.md#req-sub-042-company-usage-pricing). <!-- @impl: src/routes/admin/usage.ts::default --> <!-- @impl: src/lib/usage-report-scheduler.ts::saveReportSettings -->

The saved `sections.usageReports.rate` has a nonnegative decimal `amount` string with up to 12 integer and 12 fractional digits, a `unit` of `second`, `minute` or `hour`, and a supported uppercase `currency` code. The `codeflare-spend-` file includes recorded users only and appends `rate,rate_unit,currency,spend,company_spend` to the selected columns. The last field repeats the full-period total, not a row charge. See [company spend](billing.md#company-spend). <!-- @impl: src/routes/admin/usage.ts::usageCsv --> <!-- @impl: src/lib/usage-rate.ts::spendFields --> <!-- @impl: src/lib/usage-rate.ts::isUsageRate -->

Long files append `rangeStart,rangeEnd` and list each displayed subperiod in date order, then every user in the applied order. Shares use that column's total. Missing values are blank; `coverage` is `recorded`, `partial`, `outside_retention` or `no_record`; `sessionCountStatus` is `recorded`, `not_derivable` or `no_record`. Zero total has no defined share. Hours have four decimal places; reconcile using seconds. <!-- @impl: src/routes/admin/usage.ts::usageCsv --> <!-- @impl: src/lib/usage-periods.ts::usageCsvLine -->

#### Administration configuration and gateway discovery

For [corporate GitHub sign-in](../../sdd/spec/github.md#req-github-337-corporate-github-sign-in-configuration), configuration GET returns `sections.github.signInUrl` as a validated URL or `""`. <!-- @impl: src/routes/admin/configuration.ts::app.get('/', --> GitHub previews and runs accept optional `values.signInUrl`; on apply, omission preserves the setting and `""` clears it.

For [custom OAuth scopes](../../sdd/spec/setup.md#req-setup-030-custom-integration-oauth-scopes), the admin configuration GET includes `sections.github.customScopes` and `sections.cloudflareConnection.customScopes` when saved. When GitHub has a saved list, `sections.github.customScopesActive` indicates whether the effective connection provider is using it (`null` when Administration could not resolve the provider). Preview and Apply accept `values.customScopes`: omit it to preserve the saved list, pass `null` to restore default tiers, or send a nonempty string with one scope per line to replace it. GitHub list replacement requires `providerType: "oauth"` and a usable OAuth App (including a deployment fallback). Reset with `null` also works when `providerType` is `app`. Ordinary connection status exposes only the enabled flag. <!-- @impl: src/routes/admin/configuration.ts::app --> <!-- @impl: src/lib/admin-configuration.ts::executeConfigurationTask -->

Saved portal registrations apply on a subsequent Standard or Advanced Pi startup; the admin PUT does not reconfigure a running session. [REQ-AGENT-228](../../sdd/spec/mcp.md#req-agent-228-owner-pi-mcp-configuration-and-discovery) AC1/AC3; see [MCP configuration and migration](mcp.md#client-configuration-and-migration). <!-- @impl: entrypoint.sh::configure_pi_mcp_portals -->

The metadata route takes the configured custom-domain origin, falling back to the request origin if there is no valid configured domain. The selected origin must pass public HTTPS validation and match the incoming origin; a mismatch returns `404`. <!-- @impl: src/lib/kv-keys.ts::getBaseUrl --> <!-- @impl: src/routes/mcp-oauth.ts::createMcpOAuthRoutes --> Provider advertisement governs whether the OAuth client uses this metadata, not whether the route serves it. <!-- @impl: src/lib/mcp-portal-token.ts::beginMcpPortalConnect -->

Catalog POST accepts either a read-only transient `gateway` overlay or `{reconcileSaved:true,baseRevision}` for cleanup from complete current saved-Gateway inventories. The modes cannot be combined. The `reconciliation` object contains `status` (`unchanged` or `applied`), `removedDynamicRoutes`, `removedNativeTargetIds`, and the resulting `revision`; only persisted removals are reported as applied. GET and POST `{}` remain read-only. <!-- @impl: src/routes/admin/reasoning.ts::reasoningRoutes --> <!-- @impl: src/routes/admin/configuration-runs.ts::reconcileSavedAiRoutingConfiguration -->

Discovery and verification do not activate configuration. POST variants accept transient `gateway: {gatewayUrl, gatewayId?, replacementToken?}` overlays and otherwise reuse saved encrypted credentials. `gatewayId` is required for account API URLs and unnecessary for legacy full gateway URLs. No saved token is returned. Selected discovery also accepts `profileDraft` and `backendDescriptions`; drafts must canonicalize to the exact selected reference before provider I/O. Confirmed aiRouting Save remains the sole activation path and preserves explicit warning codes and baseRevision concurrency protection. Legacy ID-only saves preserve unchanged exact assignments and custom revisions. <!-- @impl: src/routes/admin/reasoning.ts::reasoningRoutes -->

Discovery accepts `{ route, profileRef, profileDraft?, gateway?, backendDescriptions?, maxCompletionTokens, administratorConfirmed? }` for a selected profile. Optional `administratorConfirmed` accepts only `true` and requires an exact canonical selected profile; it returns `classification: "Administrator-confirmed"`, `checkId`, and `verification.method: "administrator"` without model probes or live-check results. Omitting `profileRef` tests the finite built-in protocol bank and compares its compatible modes with enabled built-in and saved custom revisions. The route-only `outcome` is `existing-profile`, `custom-profile`, `ambiguous`, `inconclusive`, or `unsupported`. Every complete existing match returns a `matchedProfiles` entry containing `name`, exact `profileRef`, and `supportedLevels`, with no duplicate `profileDraft`. Different passing mappings remain available for administrator selection. Saved custom profiles do not expand the paid probe bank. Unknown provider properties are not inferred. <!-- @impl: src/routes/admin/reasoning.ts::reasoningRoutes -->

When no existing profile fits, an unambiguous partial candidate may produce `profileDraft` containing only passed reasoning/tool/replay modes; failed modes, unproven off, and dangling aliases are removed. Complete existing matches take precedence over partial drafts. Only custom-draft construction requires a maximal mapping with identical shared mutations; divergent partial mappings remain ambiguous. Generated drafts retain `profileDraft.classification: "Compatible, unverified"`, `toolCompatibility: { status: "unverified", levels: [] }`, and `validatedTransports: []`; generated evidence remains advisory; activation requires either a successful selected live check or explicit administrator confirmation, followed by group assignment and confirmed configuration Save. ([REQ-ENTERPRISE-037](../../sdd/spec/models-and-routing.md#req-enterprise-037-enterprise-pi-custom-profile-generation))

`diagnostics` contains bounded levels, stage, failure code, and optional HTTP status/transport. `candidateResults` retains these diagnostics and `verifiedLevels` for each tested protocol. A `completion_limit` at tool generation or replay means incomplete verification, not unsupported behavior. `requestedCompletionCeiling` echoes the chosen per-request limit: 32–16,384, default 4,096. The API range is unchanged; the UI always sends 4,096, exposes no token control, and never automatically retries or escalates. Results remain sanitized and rate limited to 5/minute. A rejected candidate stops without retry; authentication, rate-limit, server, transport, and malformed-stream errors stop further scan requests. ([REQ-ENTERPRISE-035](../../sdd/spec/models-and-routing.md#req-enterprise-035-enterprise-pi-protocol-match-selection))

HTTP 429 preserves previously completed matches as selectable recommendations, but suppresses custom drafts. Other fatal errors suppress both recommendations and drafts. REST runs first; compat is permitted only after completely consuming a REST 404, removing only `store` and `prompt_cache_key`. ([REQ-ENTERPRISE-035](../../sdd/spec/models-and-routing.md#req-enterprise-035-enterprise-pi-protocol-match-selection)) <!-- @impl: src/routes/admin/reasoning.ts::reasoningRoutes --> <!-- @impl: src/lib/reasoning-discovery.ts::discoverPiCompatibility -->

Successful selected verification or administrator confirmation returns `checkId` and server-derived `verification`: schemaVersion, profileRef, routeVersion, inventoryDigest, connectionFingerprint, canaryVersion, supportedLevels, scope, checkedAt, and optional method. `method: "administrator"` identifies confirmation rather than a live check and produces the `administrator_confirmed` Save warning. Scope is `single-model` or `observed-path`; a live observed-path check produces the untested-backend warning. Missing custom-backend descriptions do not block live verification and limit its evidence to the observed path. `routeChecks` maps route names to receipt IDs or null (clear); omission preserves only unchanged current saved authority.

Dynamic and Native temporary Save receipts last 30 days, exceeding the one-hour minimum; saved authority does not expire with them. Save validates unchanged saved authority before temporary receipt lookup. A fresh valid receipt replaces observations; an unavailable or expired receipt may fall back only to that validated saved authority. Missing unsaved proof still rejects Save. Explicit null clears proof, and present mismatched receipts reject. Private replay retention is separate. <!-- @impl: src/lib/reasoning-verification.ts::issueRouteCheck --> <!-- @impl: src/lib/native-ai-targets.ts::issueNativeTargetCheck --> <!-- @impl: src/lib/admin-configuration.ts::validateConfigurationValues -->

For unavailable receipts, retry Save without rerunning the check. If recovery still fails, use Advanced to verify the selected profile or explicitly Mark as verified, then review and Save again. No check runs automatically. Live verification still requires complete supported-level tools/replay and applicable Off checks against unchanged inventory. Both authority methods retain exact identity validation and explicit warning acknowledgment at Save. <!-- @impl: src/lib/reasoning-verification.ts::readRouteCheck --> <!-- @impl: src/lib/admin-configuration.ts::normalizeAiReasoningConfiguration -->

aiRouting accepts `fallbackRouting: {enabled:false}` or `{enabled:true,routes,defaultRoute,reasoning}` and persists it in reasoningConfiguration. Disabled or absent fallback denies unmatched users. A checked connection and complete disabled provider drafts can be saved without routes or group policies, while only live-verified or administrator-confirmed targets become eligible for access. ([REQ-ENTERPRISE-044](../../sdd/spec/setup.md#req-enterprise-044-enterprise-pi-minimum-save-and-access-policies), [REQ-ENTERPRISE-098](../../sdd/spec/setup.md#req-enterprise-098-enterprise-pi-access-policy-resolution), [REQ-ENTERPRISE-066](../../sdd/spec/setup.md#req-enterprise-066-native-provider-draft-persistence-before-access)) <!-- @impl: src/lib/admin-configuration.ts::normalizeAiReasoningConfiguration -->

Without a global default, clients submit an empty route with `reasoning: "off"`; another reasoning value without a route returns a validation error. Empty configured sanctioned-route policies remain Gateway deny-only entries; first-match selection precedes eligibility filtering. Active dynamicRoutes are the group/fallback union. Client verification flags cannot authorize routes, and an empty sanctioned runtime catalog denies sanctioned inference before upstream I/O. The independent default-off personal Pi grant still requires bound-session/current Administration/generation authorization under [REQ-ENTERPRISE-088](../../sdd/spec/setup.md#req-enterprise-088-group-scoped-native-pi-providers). ([REQ-ENTERPRISE-039](../../sdd/spec/models-and-routing.md#req-enterprise-039-enterprise-pi-default-reasoning-controls), [REQ-ENTERPRISE-044](../../sdd/spec/setup.md#req-enterprise-044-enterprise-pi-minimum-save-and-access-policies), [REQ-ENTERPRISE-098](../../sdd/spec/setup.md#req-enterprise-098-enterprise-pi-access-policy-resolution)) <!-- @impl: src/lib/admin-configuration.ts::normalizeAiReasoningConfiguration --> <!-- @impl: src/lib/access.ts::loadEnterpriseRouteConfig -->

## Billing

| Method | Path | Auth | Implements | Description |
|--------|----------|------|------------|-------------|
| POST | `/api/billing/checkout` | Session cookie | [REQ-SUB-004](../../sdd/spec/subscription.md#req-sub-004-paid-tiers-integrate-with-stripe-checkout) AC2, [REQ-SETUP-009](../../sdd/spec/setup.md#req-setup-009-subscribe-page-with-tier-selection) AC3 (challenge and exemption), [REQ-SUB-017](../../sdd/spec/subscription.md#req-sub-017-enterprise-tier-contact-flow) AC6 | Create a paid Stripe Checkout session (5/minute). Requires configured Turnstile keys and successful verification before checkout effects unless stored `billingStatus` is `active` or `trialing`. Custom is contact-only and returns `400 VALIDATION_ERROR` even with a configured price. <!-- @impl: src/routes/billing.ts::app.post('/checkout', --> |
| GET | `/api/billing/status` | Session cookie | [REQ-SUB-016](../../sdd/spec/subscription.md#req-sub-016-customer-portal-and-plan-switching) (status fallback constraint), [REQ-ENTERPRISE-307](../../sdd/spec/security.md#req-enterprise-307-enterprise-stripe-route-boundary) AC2 | Return live Stripe state when available, otherwise use persisted fields. Confirmed provider `404` triggers a cleanup attempt. Enterprise returns disabled state. <!-- @impl: src/routes/billing.ts::app.get('/status', --> |
| POST | `/api/billing/portal` | Session cookie | [REQ-SUB-016](../../sdd/spec/subscription.md#req-sub-016-customer-portal-and-plan-switching) | Create Stripe Customer Portal session (rate-limited 5/min) |
| POST | `/api/billing/switch` | Session cookie | [REQ-SUB-016](../../sdd/spec/subscription.md#req-sub-016-customer-portal-and-plan-switching) AC2–AC4, [REQ-SUB-017](../../sdd/spec/subscription.md#req-sub-017-enterprise-tier-contact-flow) AC6 | Deep-link portal for plan change confirmation (rate-limited 5/min). Custom is contact-only and returns `400 VALIDATION_ERROR` before provider I/O |
| POST | `/public/stripe/webhook` | Stripe HMAC outside Enterprise | [REQ-SUB-005](../../sdd/spec/subscription.md#req-sub-005-trial-is-compute-based-not-time-based), [REQ-SUB-015](../../sdd/spec/subscription.md#req-sub-015-stripe-webhook-signal-and-sync-pattern), [REQ-SUB-035](../../sdd/spec/subscription.md#req-sub-035-signed-billing-webhook-lifecycle), [REQ-ENTERPRISE-307](../../sdd/spec/security.md#req-enterprise-307-enterprise-stripe-route-boundary) AC3 | Outside Enterprise, verify Stripe HMAC and enforce the fail-closed 30/minute limit. Enterprise acknowledges without signature verification, limiter use, or billing mutation. Both remain subject to the outer 1 MiB body cap. |

The checkout challenge gates checkout effects, not identity resolution. Authentication runs first and can provision a first-time SaaS user independently; this route does not promise that a rejected checkout challenge leaves all account state untouched. <!-- @impl: src/middleware/auth.ts::requireIdentity --> [First-time SaaS identity](../../src/lib/access.ts#L793-L811).

The Turnstile exemption uses the stored status, not a live Stripe or subscription-ID check. [Checkout handler](../../src/routes/billing.ts#L60-L98).

Billing status does not persist a successful live snapshot. When Stripe returns `404`, it tries to clear the stored subscription fields and reset the tier to pending. A failed KV write falls back to old fields; even after a successful cleanup, that response can still carry the pre-cleanup `checkoutSessionId`. <!-- @impl: src/routes/billing.ts::app.get('/status', -->

## Deploy Keys

Direct deploy-credential management is **non-Enterprise only**. In Enterprise, authenticated GET, PUT and DELETE requests to `/api/deploy-keys` return `403 { "error": "Access denied", "code": "FORBIDDEN" }` for users and administrators alike, before route-specific limiters, JSON parsing, credential reads, provider validation or mutation. This includes malformed JSON, Cloudflare-only and mixed credential payloads; the response discloses no credential fields and stored managed connections remain unchanged ([REQ-ENTERPRISE-306](../../sdd/spec/security.md#req-enterprise-306-enterprise-direct-deploy-credential-boundary) AC1). <!-- @impl: src/routes/deploy-keys.ts::app -->

The following table describes non-Enterprise behavior. Managed GitHub App/OAuth App Connect, disconnect, refresh and administrator provider configuration remain unchanged; the direct-router denial does not revoke or migrate stored credentials.

| Method | Path | Auth | Implements | Description |
|--------|----------|------|------------|-------------|
| GET | `/api/deploy-keys` | Session cookie | [REQ-AGENT-010](../../sdd/spec/agents.md#req-agent-010-deploy-credential-storage-github-pat-cf-api-token) AC2/AC4 | Return masked deploy credentials, never full tokens; at-rest encryption is conditional on configured platform `ENCRYPTION_KEY` |
| PUT | `/api/deploy-keys` | Session cookie | [REQ-AGENT-010](../../sdd/spec/agents.md#req-agent-010-deploy-credential-storage-github-pat-cf-api-token) AC1/AC4–AC7 | Save/update deploy credentials (GitHub PAT, CF API token); shared PUT/DELETE authenticated-owner budget: 20/minute |
| DELETE | `/api/deploy-keys` | Session cookie | [REQ-AGENT-010](../../sdd/spec/agents.md#req-agent-010-deploy-credential-storage-github-pat-cf-api-token) AC3 | Erase all deploy credentials; shares the PUT/DELETE authenticated-owner 20/minute budget |

A PUT that replaces an OAuth grant with a Cloudflare PAT or clears it removes renewal metadata from the effective Cloudflare connection. Combined changes validate before saving either provider. If Cloudflare storage confirms the change but GitHub storage does not, PUT and DELETE return `503 DEPLOY_CREDENTIALS_PARTIAL_UPDATE` ([REQ-AGENT-010](../../sdd/spec/agents.md#req-agent-010-deploy-credential-storage-github-pat-cf-api-token)). Masked GET can show credential presence and the account ID, not identify which exact token was saved. Do not blindly repeat an uncertain change. A Cloudflare token and account submitted together use one account lookup for validation. <!-- @impl: src/routes/deploy-keys.ts::app -->

A stale renewal cannot overwrite a confirmed PAT replacement or restore a cleared grant. <!-- @impl: src/container/index.ts::refreshOwnedCloudflareDeployKeys --> An account-only edit can be refused if a renewal changes the credential before the edit saves. In the non-Enterprise legacy route, an account-only selection must be accessible with the stored token and, for stored OAuth, permitted by the [configured allowlist](../../sdd/spec/setup.md#req-setup-031-restrict-managed-cloudflare-oauth-accounts). The allowlist does not apply to PAT selection. PUT does not revoke the provider grant. <!-- @impl: src/routes/deploy-keys.ts::app --> <!-- @impl: src/container/index.ts::writeOwnedCloudflareDeployKeys -->

Outside Enterprise, deploy-key mutation exhaustion returns `429 RATE_LIMIT_ERROR` with `Retry-After` and rate-limit advisory headers, before credential/provider I/O. GET does not consume this budget. General resource-protection fallback and stress-bypass policy remain in [REQ-SEC-019](../../sdd/spec/security.md#req-sec-019-per-endpoint-rate-limit-policy). <!-- @impl: src/routes/deploy-keys.ts::mutationRateLimiter -->

At-rest deploy-credential encryption uses the configured platform key; absent `ENCRYPTION_KEY`, storage uses plaintext JSON. Non-Enterprise GET responses remain masked; Enterprise GET requests are denied as above. The deployment key is immutable: key rotation or key-change migration is unsupported; legacy plaintext encryption under the unchanged key is separate ([REQ-AGENT-010](../../sdd/spec/agents.md#req-agent-010-deploy-credential-storage-github-pat-cf-api-token) AC2/AC4; [REQ-SEC-004](../../sdd/spec/security.md#req-sec-004-credential-encryption-at-rest-cryptographic-contract)).

## GitHub Integration

The GitHub panel (Connect, repository list, clone) is mounted at `/api/github` ([router](../../src/routes/github.ts)); the OAuth callback is mounted separately under `/auth/github`. The repo-panel routes (`/status`, `/repos`, `/clone`) are available in every deployment mode without an advanced-session gate. When GitHub is enabled, both Vibe and Code show **GitHub Latest**. Only Code adds the browser below the [shared overview](terminal-and-ide.md#vibe-drawer-acceptance) <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> ([REQ-GITHUB-007](../../sdd/spec/github.md#req-github-007-broaden-the-panel-gate-beyond-enterprise)).

**Connect/disconnect are decoupled from the panel** — `/connect` and `/disconnect` use `authMiddleware`; the separate callback reauthenticates the live user and shares a callback limiter with GitHub login. <!-- @impl: src/routes/github-auth.ts::callbackRateLimiter --> All remain available independently of the dashboard panel. Guided Setup retains its existing flow. Settings → Integrations contains Cloudflare only. <!-- @impl: web-ui/src/components/settings/DeployKeysSection.tsx::DeployKeysSection -->

The token is never returned to the browser; `/repos` proxies GitHub server-side, for repositories accessible to the connection ([REQ-GITHUB-002](../../sdd/spec/github.md#req-github-002-github-panel-and-repository-listing)). <!-- @impl: src/routes/github.ts::app -->

In the default OAuth App flow, Recommended and Advanced request `read:org`; Minimal does not. GitHub Apps use their fixed permissions ([REQ-GITHUB-317](../../sdd/spec/github.md#req-github-317-additive-github-connection-and-scope-contract) AC4). <!-- @impl: src/lib/oauth-scopes.ts::githubScopeForTier -->

| Method | Path | Auth | Implements | Description |
|--------|----------|------|------------|-------------|
| GET | `/api/github/status` | Session cookie | [REQ-GITHUB-002](../../sdd/spec/github.md#req-github-002-github-panel-and-repository-listing) | Connection state (`enabled`, `configured`, `connected`, `login`, `source`) and optional validated corporate `signInUrl` ([REQ-GITHUB-337](../../sdd/spec/github.md#req-github-337-corporate-github-sign-in-configuration)); never the token |
| GET | `/api/github/repos` | Session cookie | [REQ-GITHUB-002](../../sdd/spec/github.md#req-github-002-github-panel-and-repository-listing) | The user's accessible repos (owner + collaborator + org member), server-side proxy; `?page=<n>` paginates, 50/page (rate-limited 60/min); rows include `pushed_at` and repository `size` (KB) when available; `409 NOT_CONNECTED` when the GitHub connection is unusable; `503 GITHUB_REFRESH_UNAVAILABLE` when GitHub token refresh is temporarily unavailable |
| GET | `/api/github/owned-repo-counts` | Session cookie | [REQ-GITHUB-324](../../sdd/spec/github.md#req-github-324-dashboard-repository-loading-during-github-token-renewal) | `200`: `{login, counts: {public, private, total}}` for a profile matching the stored login case-insensitively; `{counts: null}` if counts are unavailable or the login does not match. `409 GITHUB_CREDENTIAL_REJECTED` on explicit rejection. Shares the repository limiter. Grants needing renewal yield `200 {counts: null}` without an exchange or profile request. <!-- @impl: src/routes/github.ts::app --> |
| GET | `/api/github/connect` | Session cookie | [REQ-GITHUB-001](../../sdd/spec/github.md#req-github-001-github-token-capture-and-storage) | Start the provider authorize flow (302 to GitHub); `?tier=minimal\|recommended\|advanced` maps to the default OAuth-App scope unless an administrator saved a custom list; `503 GITHUB_NOT_CONFIGURED` when the provider or state-signing secret is unavailable (rate-limited 20/min) |
| POST | `/api/github/disconnect` | Session cookie | [REQ-GITHUB-005](../../sdd/spec/github.md#req-github-005-disconnect-and-offboarding-revocation) | Attempt best-effort provider revocation for App/OAuth, then clear the stored token even if revocation fails (20/min). Strict [offboarding](authentication.md#offboarding-handoff) is separate. |
| POST | `/api/github/clone` | Mode-aware active-user auth, CSRF | [REQ-GITHUB-004](../../sdd/spec/github.md#req-github-004-clone-a-repository-into-a-session), [REQ-GITHUB-319](../../sdd/spec/github.md#req-github-319-repository-panel-clone-handoff) | Clone `{repo, ref?, sessionId}` into a running session (20/min). `200` persists a validated, ordered inventory (20 entries maximum; cloning is uncapped). Other outcomes include `404 SESSION_NOT_FOUND`, `409 CLONE_TARGET_EXISTS`, `409 CLONE_TRACKING_UNCONFIRMED`, `502 CLONE_FAILED`, `502 UPSTREAM_ERROR`, `503 NOT_RUNNING`, `504`. |

Counts returns `409 GITHUB_CREDENTIAL_REJECTED` on a GitHub `401` without renewing. Repository listing may renew the same GitHub App or OAuth App grant once if it has a recorded expiry and was not already renewed. It retries only with a token from that exchange and stops if it observes a changed connection. An exception while first looking up the stored grant returns `500`. If no usable grant is recovered, temporary renewal failure takes precedence and returns `503 GITHUB_REFRESH_UNAVAILABLE`. An unexpected credential-read exception before or after a reactive exchange returns `502 UPSTREAM_ERROR` without replay or a credential write. Repository transport failure also returns `502 UPSTREAM_ERROR`. A missing, unreadable, unusable, or changed grant stops reactive recovery and leaves the original GitHub `401` as the final upstream response. A final GitHub `401` maps to `502 GITHUB_CREDENTIAL_REJECTED`, not a Codeflare sign-in challenge. <!-- @impl: src/routes/github.ts::app -->

In both Vibe and Code, GitHub Latest shows **Reconnect GitHub** instead of cached shortcuts when GitHub rejects the credentials. The stored connection remains intact ([REQ-GITHUB-335 AC4](../../sdd/spec/github.md#req-github-335-quiet-github-latest-refresh)). <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard -->

A losing proactive renewal can use a reread grant of the same provider type with the same login (case-insensitive), different access and refresh tokens, and a recorded expiry outside the renewal window. This does not distinguish rotation from a qualifying same-login reconnect or provide an atomic revocation or write guard. <!-- @impl: src/lib/github-token.ts::resolveGithubToken -->

A failed proactive reread does not suppress `503 GITHUB_REFRESH_UNAVAILABLE` when the refresh failure is temporary. See [REQ-GITHUB-001](../../sdd/spec/github.md#req-github-001-github-token-capture-and-storage) and [REQ-GITHUB-002](../../sdd/spec/github.md#req-github-002-github-panel-and-repository-listing). <!-- @impl: src/lib/github-token.ts::resolveGithubToken --> <!-- @impl: src/routes/github.ts::app -->

When the authenticated OAuth or GitHub App profile omits the private count, `private` and `total` are `null`; otherwise `total` sums the owned counts. Handler responses use `Cache-Control: no-store` and expose no credentials. Authentication and the shared repository limiter can reject the request before profile lookup. <!-- @impl: src/routes/github.ts::app -->

A successful checkout can fall outside the 20 retained entries and be omitted from automatic restore. That is distinct from `CLONE_TRACKING_UNCONFIRMED`, which means the checkout succeeded but inventory conflicts exhausted the tracking retries. `CLONE_FAILED` is a host clone failure; `UPSTREAM_ERROR` means the Worker could not reach the container. <!-- @impl: src/routes/github.ts::app.post('/clone', -->

<a id="shared-write-csrf"></a>
<a id="shared-mutation-csrf"></a>
The clone, multipart recovery and migration retry POSTs use the shared CSRF gate. A matching cookie and header pair passes this gate. Without a complete pair, send `X-Requested-With`. A mismatched pair is rejected even if that header is present. Recovery GET does not use the write gate. <!-- @impl: src/lib/access.ts::authenticateRequest -->

Both GitHub and Cloudflare Connect accept `from=onboarding` at authorization start. Codeflare signs that choice into the bucket-bound state. After validating the live session and claiming valid, unused state, callbacks return to `/app/onboarding` for [Guided Setup](../../sdd/spec/authentication.md#req-auth-015-guided-onboarding-flow) or `/app/` otherwise. Callback parameters cannot override that destination.

A provider error without state returns to `/app/` before authentication. Otherwise an unavailable provider or signing secret returns `unavailable` before authentication. Configured callbacks with state require a live session even on provider errors. Failed authentication redirects to `/?error=session-expired`; invalid or replayed state returns `expired` on `/app/`. GitHub maps provider errors to `denied`. See [Cloudflare Integration](#cloudflare-integration) for its error mappings.

The OAuth callback is mounted separately under `/auth/github` (`src/routes/github-auth.ts`, registered via `app.route('/auth/github', githubAuthRoutes)` in `src/index.ts`) — it is **not** an `/api/github` route:

| Method | Path | Auth | Implements | Description |
|--------|----------|------|------------|-------------|
| GET | `/auth/github/connect/callback` | Session cookie except for fixed early redirects | [REQ-GITHUB-001](../../sdd/spec/github.md#req-github-001-github-token-capture-and-storage), [REQ-AUTH-015](../../sdd/spec/authentication.md#req-auth-015-guided-onboarding-flow) AC5 | Connect redirect URI, distinct from SaaS login at `/auth/github/callback`. Exchanges the code after state validation, saves the GitHub-only repository token and returns to the signed entry point. Never issues a session cookie. See [provider configuration and fallback](configuration.md#github-connect-provider-fallback). |

The **new-session** clone path is not a GitHub route: `POST /api/sessions` accepts an optional `clone: { repo, ref? }` field ([REQ-GITHUB-004](../../sdd/spec/github.md#req-github-004-clone-a-repository-into-a-session)). Under [REQ-GITHUB-014](../../sdd/spec/github.md#req-github-014-clone-created-session-resume), the session retains that directive and sends it during Start configuration. A failed configuration request also blocks Start when the session has tracked targets but no original directive. Actual cloning is separate: terminal startup does not wait for missing targets before releasing the agent; VS Code keeps its prior order. Git failures are logged and remain nonfatal; existing targets are preserved. <!-- @impl: src/routes/container/lifecycle-init.ts::configureContainerDO -->

Under [REQ-GITHUB-015](../../sdd/spec/github.md#req-github-015-workspace-repository-tracking) the session retains up to 20 tracked repositories. Inventory uses `origin` for each top-level checkout when present or its sole remote otherwise, and requires an eligible GitHub URL. More than 20 top-level directories skips the entire scan and leaves prior tracking unchanged. <!-- @impl: host/src/metrics.ts::collectWorkspaceRepos --> [REQ-GITHUB-016](../../sdd/spec/github.md#req-github-016-tracked-repository-restoration) attempts absent tracked repositories in order. Terminal release does not wait for these attempts. By default, no new attempt starts after the 180-second overall budget and each started attempt has a separate 120-second timeout. Both are configurable; a per-repository timeout of zero disables that timeout.

## Cloudflare Integration

Per-user "Connect to Cloudflare" OAuth is available in every deployment mode when the shared client is configured. Mounted at `/api/cloudflare` (`src/routes/cloudflare.ts`), whose routes use `authMiddleware` (`requireActiveUser`); pending/blocked users are rejected in app-owned OIDC modes. The callback is mounted separately under `/auth/cloudflare` (`src/routes/cloudflare-auth.ts`) and authenticates the live session before exchanging a code. Fixed early redirects are public. Guided Setup and Settings expose connection without an advanced-session entitlement.

GitHub and Cloudflare status include `customScopesEnabled: true` when [custom OAuth scopes](../../sdd/spec/setup.md#req-setup-030-custom-integration-oauth-scopes) apply. Connect then uses only the saved list, regardless of `tier`. The status response does not include the list.

When the client is unconfigured, `/api/cloudflare/connect` returns `503 CLOUDFLARE_NOT_CONFIGURED`. The callback follows the [shared Connect rules](#github-integration): an error without state maps immediately, otherwise a missing provider returns `?cloudflare=unavailable`. With a configured provider and valid, unspent state, connections started in Guided Setup return to `/app/onboarding`, including for `select-account`.

The provider's `access_denied` maps to `?cloudflare=denied`; `invalid_scope` from authorization or exchange maps to `?cloudflare=invalid-scope`. `temporarily_unavailable` from authorization or exchange maps to `?cloudflare=provider-unavailable`. Other unmapped provider callback errors return `?cloudflare=error`; no provider text is reflected. Client configuration enables availability, not owner authorization: callback state remains bound to the initiating user, and status, account selection and disconnection use that owner’s grant. Enterprise Browser Run credentials remain separate. The token is never returned to the browser ([REQ-AGENT-064](../../sdd/spec/agents.md#req-agent-064-connect-to-cloudflare-via-oauth)).

| Method | Path | Auth | Implements | Description |
|--------|----------|------|------------|-------------|
| GET | `/api/cloudflare/status` | Session cookie | [REQ-AGENT-064](../../sdd/spec/agents.md#req-agent-064-connect-to-cloudflare-via-oauth), [REQ-AGENT-313](../../sdd/spec/agents.md#req-agent-313-cloudflare-custom-oauth-scope-requests), [REQ-AGENT-262](../../sdd/spec/agents.md#req-agent-262-cloudflare-oauth-account-selection-return) AC2 (UI retry context) | Connection state (`configured`, `connected`, `accountId`, `source`) and optional `customScopesEnabled: true`; when connected without a selected account, `accounts` is included if discovery succeeds; never the token. `503` means credential state is temporarily unavailable; retry rather than treating it as disconnected. <!-- @impl: src/routes/cloudflare.ts::app.get('/status', --> |
| GET | `/api/cloudflare/connect` | Session cookie | [REQ-AGENT-064](../../sdd/spec/agents.md#req-agent-064-connect-to-cloudflare-via-oauth), [REQ-AGENT-313](../../sdd/spec/agents.md#req-agent-313-cloudflare-custom-oauth-scope-requests) | Start the OAuth authorize flow (302 to `dash.cloudflare.com/oauth2/auth`); `?tier=minimal\|recommended\|advanced` maps to the default OAuth scope (incl. `offline_access`) unless an administrator saved a custom list; `503 CLOUDFLARE_NOT_CONFIGURED` when no client configured (rate-limited 20/min) |
| POST | `/api/cloudflare/account` | Session cookie | [REQ-AGENT-064](../../sdd/spec/agents.md#req-agent-064-connect-to-cloudflare-via-oauth) AC2/AC4 (token context) | Select the account `{accountId}` for a connected token; `400 ACCOUNT_INVALID` when the token cannot access it or, for managed OAuth only, the [allowlist](../../sdd/spec/setup.md#req-setup-031-restrict-managed-cloudflare-oauth-accounts) disallows it (rate-limited 20/min). <!-- @impl: src/routes/cloudflare.ts::app --> <!-- @impl: src/lib/cloudflare-token.ts::setCloudflareAccount --> |
| POST | `/api/cloudflare/disconnect` | Session cookie | [REQ-AGENT-064](../../sdd/spec/agents.md#req-agent-064-connect-to-cloudflare-via-oauth) | For OAuth, revoke before clearing; unavailable provider or failed revocation retains local retry state. Non-OAuth/absent credentials can clear without a provider. `503` means reload and retry, not a confirmed clear; an overlapping newer authorization can remain connected (rate-limited 20/min). |

For managed OAuth, the configured allowlist filters picker choices. If it excludes a saved selection, status omits `accountId` and the grant stays connected. [REQ-SETUP-031 AC2](../../sdd/spec/setup.md#req-setup-031-restrict-managed-cloudflare-oauth-accounts) <!-- @impl: src/routes/cloudflare.ts::app.get('/status', --> <!-- @impl: src/lib/cloudflare-token.ts::getCloudflareConnectionStatus -->

| Method | Path | Auth | Implements | Description |
|--------|----------|------|------------|-------------|
| GET | `/auth/cloudflare/connect/callback` | Session cookie except for fixed early redirects | [REQ-AGENT-064](../../sdd/spec/agents.md#req-agent-064-connect-to-cloudflare-via-oauth), [REQ-AUTH-015](../../sdd/spec/authentication.md#req-auth-015-guided-onboarding-flow) AC5 | Redirects to `/?error=session-expired` on failed live authentication; otherwise redirects with `?cloudflare=connected\|select-account\|no-accounts\|account-not-allowed\|denied\|invalid-scope\|expired\|unavailable\|provider-unavailable\|error`. |

The callback re-derives session identity and verifies bucket-bound, single-use OAuth state before exchanging the code. Accessible accounts are eligible unless a configured [allowlist](../../sdd/spec/setup.md#req-setup-031-restrict-managed-cloudflare-oauth-accounts) excludes them. An accepted owner write saves the grant together with any selected account: the eligible prior selection or the sole eligible account ([REQ-AGENT-064](../../sdd/spec/agents.md#req-agent-064-connect-to-cloudflare-via-oauth)). An offboarding refusal redirects with `?cloudflare=error` ([REQ-AUTH-026](../../sdd/spec/authentication.md#req-auth-026-admin-user-offboarding)).

If account discovery fails, is incomplete, or leaves no eligible accounts (with or without an allowlist), the callback attempts to revoke the newly exchanged grant without changing the redirect ([REQ-AGENT-239 AC5](../../sdd/spec/agents.md#req-agent-239-cloudflare-oauth-recovery-preserves-saved-authorization)). It also attempts revocation after a definite write refusal, but not after an uncertain write because the grant might have been saved ([REQ-AUTH-026](../../sdd/spec/authentication.md#req-auth-026-admin-user-offboarding)).

`select-account` means the new grant is saved but needs an account choice. `error` from a failed lookup, `no-accounts` from an empty grant, and `account-not-allowed` when none of the accessible accounts match the allowlist leave the saved connection intact. The app shows failure guidance directly to the returning user and opens Integrations for account selection. Guided Setup handles both on its Cloudflare card ([REQ-AGENT-262](../../sdd/spec/agents.md#req-agent-262-cloudflare-oauth-account-selection-return), [REQ-AGENT-239](../../sdd/spec/agents.md#req-agent-239-cloudflare-oauth-recovery-preserves-saved-authorization)). The callback never mints a session cookie. Register this exact callback URL.

## Public (Unauthenticated)

In SaaS mode, unauthenticated `GET /` serves prerendered landing assets through the Worker's `/landing/` rewrite. Default mode instead redirects `GET /` to `/app/` and never serves that landing. The canonical marketing URL remains `https://codeflare.ch/`, not `/landing/`; cross-document view transitions apply only to same-origin landing documents when both documents opt in. The SaaS `/login` SPA does not opt in; the onboarding landing-login document can participate. This source contract is not browser-acceptance evidence ([REQ-LANDING-017](../../sdd/spec/landing.md#req-landing-017-mode-aware-landing-dispatch), [REQ-LANDING-003](../../sdd/spec/landing.md#req-landing-003-landing-social-share-and-search-metadata), [REQ-LANDING-004](../../sdd/spec/landing.md#req-landing-004-first-paint-stability-and-immutable-asset-caching)).

| Method | Path | Auth | Implements | Description |
|--------|----------|------|------------|-------------|
| GET | `/public/auth/providers` | none | [REQ-AUTH-013](../../sdd/spec/authentication.md#req-auth-013-custom-branded-login-page) AC2–AC3 (login chooser), [REQ-AUTH-002](../../sdd/spec/authentication.md#req-auth-002-saas-mode-uses-direct-github-oauth) AC1 (GitHub login context) | Auth providers (outside CF Access gate) |
| GET | `/public/onboarding-config` | none | [REQ-SETUP-231](../../sdd/spec/setup.md#req-setup-231-deployment-mode-entry) AC1 (onboarding context; handler `src/routes/public/index.ts`) | Turnstile site key + onboarding status |
| GET | `/public/tiers` | none | [REQ-SUB-009](../../sdd/spec/subscription.md#req-sub-009-admin-configurable-tiers-via-management-panel) AC3–AC4 (shared tier-config context, not full endpoint coverage) | Tier catalog, including contact-only Custom, with `sessionModes` and optional `advancedPriceMonthly` |
| POST | `/public/waitlist` | none | [REQ-SETUP-231](../../sdd/spec/setup.md#req-setup-231-deployment-mode-entry) AC1 (onboarding context); [REQ-SEC-007](../../sdd/spec/security.md#req-sec-007-rate-limiting-infrastructure) (limiter infrastructure, not full endpoint coverage) | Waitlist signup with Turnstile (5 requests per 60 seconds by IP, or anonymous fallback; fail-closed limiter). Accepted non-SaaS stress mode bypasses the limiter; SaaS plus stress mode is rejected before routing |
| GET | `/public/contact-config` | none | [REQ-LANDING-002](../../sdd/spec/landing.md#req-landing-002-demo-request-contact-pipeline) | Turnstile site key for the landing contact form (SaaS or onboarding mode) |
| POST | `/public/contact` | none | [REQ-LANDING-002](../../sdd/spec/landing.md#req-landing-002-demo-request-contact-pipeline), [REQ-SEC-007](../../sdd/spec/security.md#req-sec-007-rate-limiting-infrastructure) | Demo-request submission: Turnstile-verified, relayed to admins as email, never persisted (rate-limited 5/min) |

The login surface calls auth-provider discovery before rendering its choices ([REQ-AUTH-013](../../sdd/spec/authentication.md#req-auth-013-custom-branded-login-page) AC3), making it the primary public discovery call. Check the canonical production deployment without a session:

```sh
curl -fsS https://codeflare.ch/public/auth/providers \
  | jq '{providers: [.providers[] | {id, type, name, loginUrl}]}'
```

The response is `{ "providers": [...] }`; an empty array is valid, including Enterprise mode. No traffic ranking is maintained here: “primary” identifies the login-discovery flow, not a measured most-used endpoint. <!-- @impl: src/index.ts::app -->

| Field | Type and meaning |
|---|---|
| `providers` | Array of available login-provider records |
| `providers[].id` | String provider identifier; direct GitHub mode uses `github` |
| `providers[].type` | String provider type from configured Access IdPs, not a closed enum here; direct GitHub uses `github` |
| `providers[].name` | String display name; direct GitHub uses `GitHub` |
| `providers[].loginUrl` | Optional string, present as `/auth/github/login` in direct GitHub mode |

The jq projection emits `null` for an absent `loginUrl`; that does not add a null-valued field to the raw response or establish a successful live call.

## Discoverability Documents

The Worker serves direct discovery documents before the setup-completion gate. It generates robots, the sitemap and the short guide with `src/lib/seo.ts`. The landing build produces the Markdown files and full text. Canonical links always point to `https://codeflare.ch`, not staging.

| Method | Path | Auth | Public mode (SaaS / onboarding) | Private mode (neither SaaS nor onboarding) | Implements |
|--------|------|------|----------|----------|------------|
| GET | `/robots.txt` | None | `200` — allows the marketing surface, uses `Disallow` prefixes `/app/`, `/api/`, `/auth/`, and `/setup`, points at `/sitemap.xml`; `/login` remains crawlable so its `noindex` response directive is observed | `200` — disallow-all | [REQ-LANDING-003](../../sdd/spec/landing.md#req-landing-003-landing-social-share-and-search-metadata), [REQ-LANDING-008](../../sdd/spec/landing.md#req-landing-008-login-crawler-exclusion-controls) |
| GET | `/sitemap.xml` | None | `200` — canonical homepage (hourly recrawl hint) and privacy policy (no hint) | `404` | [REQ-LANDING-033](../../sdd/spec/landing.md#req-landing-033-public-sitemap-inventory-and-recrawl-hints), [REQ-LANDING-003](../../sdd/spec/landing.md#req-landing-003-landing-social-share-and-search-metadata), [REQ-LANDING-008](../../sdd/spec/landing.md#req-landing-008-login-crawler-exclusion-controls) |
| GET | `/llms.txt` | None | `200` — llmstxt.org-convention product summary | `404` | [REQ-LANDING-003](../../sdd/spec/landing.md#req-landing-003-landing-social-share-and-search-metadata) |
| GET, HEAD | `/index.md`, `/landing/privacy/index.md` | None | `200` `text/markdown` with a canonical `Link` to the corresponding HTML page; `404` if missing | `404` | [REQ-LANDING-025](../../sdd/spec/landing.md#req-landing-025-public-reading-formats-and-search-identities) |
| GET, HEAD | `/llms-full.txt` | None | `200` `text/plain` combining both public documents; `404` if missing | `404` | [REQ-LANDING-025](../../sdd/spec/landing.md#req-landing-025-public-reading-formats-and-search-identities) |

Standalone reading files carry `X-Robots-Tag: noindex`. After normal setup and session routing, GET or HEAD on `/` or `/landing/privacy/` in public mode with exactly `Accept: text/markdown` selects that page’s Markdown instead of HTML. Both representations vary on `Accept`. Missing or unlisted public `.md` documents return `404` for GET and HEAD instead of the application shell. Application routes and authenticated file handlers keep their own routing. Private and noncanonical HTML responses carry `noindex`; the shell itself declares `noindex` even when served at a canonical URL.

Public mode is exactly SaaS **or** onboarding; Enterprise alone remains private, but Enterprise does not independently override combined public flags. Public documents advertise marketing only and exclude protected app routes; they do not expose user data.

The Worker adds `X-Robots-Tag: noindex, nofollow` to login documents served at `/login` or `/login/`; the sitemap omits the login route. The prerendered onboarding login also embeds `noindex, nofollow` in its HTML, including when served from `/landing/login/` ([REQ-LANDING-008](../../sdd/spec/landing.md#req-landing-008-login-crawler-exclusion-controls)).

## Setup

The setup wizard configures a fresh Codeflare deployment. It provisions Cloudflare resources (R2 credentials, DNS records, Access applications) and stores the resulting configuration in Workers KV so the application can serve requests.

| Method | Path | Auth | Implements | Description |
|--------|----------|------|------------|-------------|
| POST | `/api/setup/configure` | Public (pre-setup); admin (post-setup) | [REQ-SETUP-001](../../sdd/spec/setup.md#req-setup-001-first-time-setup-requires-zero-pre-configuration), [REQ-SETUP-005](../../sdd/spec/setup.md#req-setup-005-post-setup-reconfiguration-requires-admin-auth), [REQ-SETUP-013](../../sdd/spec/setup.md#req-setup-013-managed-environment-configuration) | Run the setup wizard (streams NDJSON progress) |
| GET | `/api/setup/status` | Public | [REQ-SETUP-001](../../sdd/spec/setup.md#req-setup-001-first-time-setup-requires-zero-pre-configuration) | Whether setup is complete (always public) |
| GET | `/api/setup/detect-token` | Public (pre-setup); admin (post-setup) | [REQ-SETUP-005](../../sdd/spec/setup.md#req-setup-005-post-setup-reconfiguration-requires-admin-auth), [REQ-SETUP-008](../../sdd/spec/setup.md#req-setup-008-setup-helper-endpoints-support-prefill-and-detection) | Detect and verify the Cloudflare API token |
| GET | `/api/setup/prefill` | Public (pre-setup); admin (post-setup) | [REQ-SETUP-005](../../sdd/spec/setup.md#req-setup-005-post-setup-reconfiguration-requires-admin-auth), [REQ-SETUP-008](../../sdd/spec/setup.md#req-setup-008-setup-helper-endpoints-support-prefill-and-detection), [REQ-SETUP-013](../../sdd/spec/setup.md#req-setup-013-managed-environment-configuration), [REQ-ENTERPRISE-025](../../sdd/spec/setup.md#req-enterprise-025-active-coding-agents-configured-in-the-setup-wizard) | Prefill setup form without returning managed repository PAT or public-key bytes |

Before Setup completes, [AD10](../decisions/README.md#ad10-bootstrap-window-pre-setup-endpoints-csrf-and-worker-name-derivation) defines an intentionally unauthenticated bootstrap with relaxed CSRF checks. Once complete, the protected Setup endpoints require an admin-role session; status stays public.

### When Setup Runs

| Scenario | Auth requirement | Entry point |
|---|---|---|
| **First-time setup** (`setup:complete` not set in KV) | Public -- no authentication required | `POST /api/setup/configure` |
| **Reconfigure** (`setup:complete` is `"true"`) | Admin auth via Cloudflare Access | `POST /api/setup/configure` |

The conditional auth middleware in `src/routes/setup/index.ts` checks `KV.get('setup:complete')` on every request. When the value is `"true"`, the request must pass through `authMiddleware` and `requireAdmin` before reaching the configure handler.

### Request Format

```
POST /api/setup/configure
Content-Type: application/json

{
  "customDomain":   "claude.example.com",
  "allowedUsers":   ["alice@example.com", "bob@example.com"],
  "adminUsers":     ["alice@example.com"],
  "allowedOrigins": [".example.com"],
  "managedEnvironment": {
    "enabled": true,
    "repository": "owner/private-curation",
    "personalAccessToken": "github_pat_...",
    "publicKey": "<64 lowercase hex characters>"
  }
}
```

Validation rules (enforced before streaming starts; field shapes use Zod):

- `customDomain` -- non-empty string matching a valid domain pattern.
- `allowedUsers` -- non-empty array of valid email addresses.
- `adminUsers` -- non-empty array of valid emails; every admin must also appear in `allowedUsers`.
- `allowedOrigins` -- optional array of domain suffix patterns (each must start with `.`).
- `managedEnvironment` -- optional strict object. Disabled form is `{ "enabled": false }`. Enabled form requires `owner/name`, a repository-scoped read PAT, and a raw lowercase 64-hex Ed25519 public key.
- `strictGatewayEgress` -- optional boolean. Enabling requires Enterprise and the `EGRESS` binding. Disabling while effective managed-resource policy remains protected returns HTTP 400 before streaming; the same request may transition that policy to mutable ([REQ-SETUP-016](../../sdd/spec/setup.md#req-setup-016-managed-resource-policy-safety)).

The PAT and public key are required on first configuration. Blank values preserve the selected encrypted boundary during reconfiguration. A replacement public key is selected only after the latest immutable release verifies with it without rolling back the active sequence. <!-- @impl: src/lib/remote-curation.ts::configureManagedEnvironment -->

The Cloudflare API token is read from the `CLOUDFLARE_API_TOKEN` environment binding, not from the request body.

### Configuration Steps

The configure endpoint runs steps sequentially, streaming progress over NDJSON.

**Step 1 -- `get_account`**

Source: `src/routes/setup/account.ts`

Calls `GET /accounts` on the Cloudflare API to retrieve the account ID associated with the API token. The first account in the response is used.

**Step 2 -- `derive_r2_credentials`**

Source: `src/routes/setup/credentials.ts`

Derives S3-compatible R2 credentials from the existing API token without needing extra permissions:

- **Access Key ID** = the token's own ID (from `GET /user/tokens/verify`).
- **Secret Access Key** = hex-encoded SHA-256 hash of the raw token value.

**Step 3 -- `set_secrets`**

Source: `src/routes/setup/secrets.ts`

Sets `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` as Worker secrets via `PUT /accounts/{id}/workers/scripts/{name}/secrets`.

If the API returns error code `10215` (latest version not deployed -- common after `wrangler versions upload`), the handler deploys the latest Worker version at 100% traffic and retries the secret write.

Setup reconfiguration does not infer user offboarding from `allowedUsers`; destructive user cleanup is outside this endpoint.

**Optional managed environment step -- `configure_managed_environment`**

**Requirements:** [REQ-SETUP-013](../../sdd/spec/setup.md#req-setup-013-managed-environment-configuration), [REQ-SETUP-014](../../sdd/spec/setup.md#req-setup-014-managed-repository-credential-boundary), [REQ-AGENT-147](../../sdd/spec/agents.md#req-agent-147-signed-managed-agent-configuration-releases), [REQ-STOR-025](../../sdd/spec/storage.md#req-stor-025-managed-deployment-cache-migration), [REQ-STOR-026](../../sdd/spec/storage.md#req-stor-026-managed-deployment-cache-identity)

Creates the deterministic, Worker-identifiable deployment cache bucket with existing R2 credentials, resolves the numeric GitHub repository identity, verifies and caches the first immutable signed release, primes its configuration-fingerprint namespace, encrypts the PAT, and selects the configuration only after the trust boundary is usable. Replacement repository/key namespaces cannot move prior active state; same-trust PAT replacement does not advance an existing active pointer inside the Setup transaction. <!-- @impl: src/lib/remote-curation.ts::configureManagedEnvironment -->

Existing deployments rebuild a verified release in the recognizable bucket before recording a separate operational cache mapping; the selected repository and trust configuration is not rewritten. The exact legacy opaque bucket is emptied and deleted only after the mapping is active, with incomplete cleanup retained for a later resolver retry. Disabling retains cache and credential history for recovery and schedules normal baked reconciliation without offboarding. <!-- @impl: src/lib/remote-curation.ts::prepareManagedCacheMigration --> <!-- @impl: src/lib/remote-curation.ts::cleanupLegacyManagedCache -->

**Step 4 -- `configure_custom_domain`**

Source: `src/routes/setup/custom-domain.ts`

1. **Zone resolution** -- looks up the Cloudflare zone ID by trying progressively shorter domain suffixes (supports ccTLDs like `.co.uk`).
2. **DNS upsert** -- creates or updates a proxied CNAME record pointing the custom domain to `{workerName}.{accountSubdomain}.workers.dev`.
3. **Worker route** -- creates the route pattern `{customDomain}/*` mapped to the worker script. Handles "already exists" errors by updating the existing route.

The DNS record name is relative to the resolved zone (`@` when the hostname equals the zone, otherwise the hostname minus the zone suffix), so a subdomain zone such as `sub.example.com` yields `app` for `app.sub.example.com`.

**Step 5 -- `create_access_app`**

Source: `src/routes/setup/access.ts`

**When GitHub OIDC is NOT configured** (default, or a session-OIDC mode -- SaaS or onboarding -- without `OAUTH_CLIENT_ID`):
1. Upserts mode-appropriate Cloudflare Access groups scoped to the worker name:
   - `{workerName}-admins` -- contains admin emails.
   - `{workerName}-users` -- contains non-admin allowed emails (created only for non-SaaS deployments with non-admin users).
2. Prunes legacy Access apps that used older domain patterns.
3. Creates or updates a self-hosted Access application. Non-Enterprise protects `/app/*` (primary), `/app`, `/api/*`, `/setup`, and `/setup/*`; Enterprise uses a host-scoped application.
4. In non-SaaS mode, upserts an "Allow users" policy referencing the admin and any user group.
   - SaaS without GitHub OIDC instead uses `login_method` policy includes and skips the regular-user group; the Worker applies per-user tier authorization. The admin group is not a SaaS policy include.
5. Stores Access configuration in KV (audience tag, group IDs, auth domain).

**When GitHub OIDC IS configured** (session-OIDC mode -- `SAAS_MODE=active` OR `ONBOARDING_LANDING_PAGE=active` -- plus `OAUTH_CLIENT_ID`):
The `create_access_app` progress slot runs as a no-op and still emits `running` and `success`. <!-- @impl: src/routes/setup/index.ts::runSetupConfiguration --> Setup provisions no CF Access groups, app or policies for this step; GitHub OAuth session cookies handle authentication directly. Provisioning is the part that is skipped under [REQ-SETUP-012](../../sdd/spec/setup.md#req-setup-012-setup-wizard-step-sequence) AC6. The skip mirrors the `isSessionOidcMode` runtime guard, so an onboarding-mode deployment does not get a stray Access app whose edge 302 would break the credential-less vault service-worker registration. Admin users created via allowedUsers are assigned the Custom tier automatically.

**Step 6 -- `configure_turnstile` (conditional)**

Source: `src/routes/setup/turnstile.ts`

Runs only when the `ONBOARDING_LANDING_PAGE` env var is active OR SaaS mode is enabled. Creates or updates a Turnstile widget in `managed` mode for the custom domain (and the workers.dev hostname). Stores the site key and secret in KV.

**Enterprise steps (conditional, `ENTERPRISE_MODE` only)**

Source: `src/routes/setup/index.ts`

Each runs only when its field is present in the request body, so unrelated reconfigures stay quiet:

- `configure_access_groups` — persists the user/admin Access-group name lists (CSV-joined; an empty list clears the key). [REQ-ENTERPRISE-010](../../sdd/spec/authentication.md#req-enterprise-010-access-gated-jit-user-provisioning), [REQ-ENTERPRISE-312](../../sdd/spec/setup.md#req-enterprise-312-admin-access-group-configuration)
- `configure_model_routing` — persists the route catalog, defaults, per-route context and capability-profile assignments, and per-group routing. [REQ-ENTERPRISE-012](../../sdd/spec/setup.md#req-enterprise-012-setup-configured-dynamic-route-catalog-and-access-group-list), [REQ-ENTERPRISE-013](../../sdd/spec/models-and-routing.md#req-enterprise-013-per-group-dynamic-routing), [REQ-ENTERPRISE-022](../../sdd/spec/models-and-routing.md#req-enterprise-022-per-route-context-windows-for-dynamic-routes), [REQ-ENTERPRISE-031](../../sdd/spec/models-and-routing.md#req-enterprise-031-enterprise-pi-capability-profile-administration)

The Setup compatibility shape still reads historical `routeReasoningProfiles`. GLM and Kimi IDs propose `workers-ai-glm-thinking` and `workers-ai-kimi-k-thinking` assignments respectively; GPT-OSS remains unresolved and requires administrator reassignment. No proposal is persisted before Apply writes the complete `setup:reasoning_configuration` document, and every catalog route still requires a positive context window and executable assignment.

- `configure_ai_gateway` — persists the canonical AI Gateway URL and, for account API URLs, its gateway name (both plain), plus the token (encrypted at rest, no-clobber on blank). Legacy full gateway URLs remain supported. [REQ-ENTERPRISE-017](../../sdd/spec/setup.md#req-enterprise-017-ai-gateway-configured-in-the-setup-wizard)
- `configure_browser_rendering` — persists the admin Browser Rendering account id and token (encrypted when `ENCRYPTION_KEY` is configured, AD32 plaintext fallback otherwise; presence-only prefill and no-clobber on blank, with no masked-save sentinel). [REQ-BROWSER-007](../../sdd/spec/browser-run.md#req-browser-007-enterprise-admin-configured-browser-rendering-token)
- `configure_strict_egress` — writes `setup:strict_egress` as `'active'`/`'inactive'` after the pre-stream protected-policy check. [REQ-ENTERPRISE-310](../../sdd/spec/setup.md#req-enterprise-310-configure-strict-gateway-egress), [REQ-SETUP-016](../../sdd/spec/setup.md#req-setup-016-managed-resource-policy-safety)
- `configure_r2_sse` — writes `setup:r2_sse_disabled` as `'active'`/`'inactive'`. [REQ-ENTERPRISE-018](../../sdd/spec/storage.md#req-enterprise-018-governed-mode-toggle-and-configuration-surface)
- `configure_downloads_disabled` — writes `setup:downloads_disabled` as `'active'`/`'inactive'`. [REQ-ENTERPRISE-309](../../sdd/spec/setup.md#req-enterprise-309-configure-view-only-storage)
- `configure_active_agents` — validates the selection against build-installed, gateway-capable coding agents (rejects empty, non-capable, or omitted CLIs) and writes `setup:active_agents` as a JSON array. [REQ-ENTERPRISE-025](../../sdd/spec/setup.md#req-enterprise-025-active-coding-agents-configured-in-the-setup-wizard), [REQ-AGENT-123](../../sdd/spec/agents.md#req-agent-123-installed-agent-runtime-availability)

**Step 7 -- `finalize`**

Writes final KV state and marks setup as complete.

These are canonical provisioning slots, not a promise that every mode emits seven placeholder rows. Conditional Turnstile, cleanup and enterprise extension steps appear when applicable. Attempted steps retain source order; `create_access_app` still emits progress in session OIDC without provisioning Access.

### NDJSON Stream Contract

The response uses content type `application/x-ndjson`. Each line is a self-contained JSON object terminated by `\n`.

**Progress messages**

```json
{"step":"get_account","status":"running"}
{"step":"get_account","status":"success"}
{"step":"derive_r2_credentials","status":"running"}
{"step":"derive_r2_credentials","status":"success"}
```

Status values for in-progress steps:

| Value | Meaning |
|---|---|
| `running` | Step has started |
| `success` | Step completed successfully |
| `error` | Step failed; includes an `error` field with the message |

**Completion message**

Every stream ends with exactly one completion object containing `done: true`.

**Success (example showing two of the returned steps):**

```json
{
  "done": true,
  "success": true,
  "steps": [
    {"step":"get_account","status":"success"},
    {"step":"derive_r2_credentials","status":"success"}
  ],
  "workersDevUrl": "https://codeflare.account.workers.dev",
  "customDomainUrl": "https://claude.example.com"
}
```

`workersDevUrl` is the legacy name for the HTTPS URL of the host that received the Setup request. In this initial Setup example, that host is the `workers.dev` entry URL. If the request is sent to `claude.example.com` during reconfiguration, `workersDevUrl` is `https://claude.example.com` instead. `customDomainUrl` is the domain configured by Setup and the link the wizard uses on success. Neither response field changes how Setup resolves the DNS target. [REQ-SETUP-011](../../sdd/spec/setup.md#req-setup-011-setup-stream-completion-payload-contract) <!-- @impl: src/routes/setup/index.ts::runSetupConfiguration --> <!-- @impl: web-ui/src/stores/setup.ts::setupStore -->

**Failure:**

```json
{
  "done": true,
  "success": false,
  "steps": [
    {"step":"get_account","status":"success"},
    {"step":"derive_r2_credentials","status":"error","error":"Failed to derive R2 credentials"}
  ],
  "error": "Failed to derive R2 credentials"
}
```

**Detecting completion**

Read lines from the stream until you parse an object where `done === true`. Then check `success` to determine the outcome. The `steps` array provides the cumulative status of every step attempted, including which step failed and the error message.

**Detecting lock contention**

If another configure run is already in progress, the stream immediately emits:

```json
{"done":true,"success":false,"error":"Setup configuration is already in progress. Please wait and try again."}
```

No step progress messages are sent in this case. An active Environment run likewise returns a terminal refusal without `steps` or provisioning, with the distinct error `An Environment settings change is already in progress. Please wait and try again.` The Setup coordinator `setup:configuration` owns Setup-versus-Setup exclusion and durable input-bound recovery. Setup checks for an active Environment run before provisioning; that check is separate from the Setup lock. See [REQ-SETUP-004](../../sdd/spec/setup.md#req-setup-004-setup-is-idempotent) and [REQ-SETUP-011](../../sdd/spec/setup.md#req-setup-011-setup-stream-completion-payload-contract) AC3. <!-- @impl: src/container/index.ts::configureDeployment --> <!-- @impl: src/routes/setup/index.ts::runSetupConfiguration --> Successful completion releases admission; a fresh definite terminal `ValidationError` or known pre-provisioning refusal because an Environment run is active also releases fresh admission after all started operations settle. Wait for the active run to finish before resubmitting.

Uncertain provider/transport outcomes or interruption retain the original configuration fingerprint: resubmit that same validated configuration through the authorized route until success. A later validation failure or pre-provisioning refusal does not release a previously uncertain task. Different input is refused with a terminal `success: false` recovery message. There is no TTL takeover or reset endpoint; the NDJSON envelope is unchanged.

### Error Recovery

On step failure, the handler sends terminal completion with `success: false`, the cumulative attempted-step list and error details, then closes the stream. Partial KV progress remains. Initial setup is not marked complete by a failed run; failed admin reconfiguration preserves an existing `setup:complete = "true"` and remains admin-gated rather than reopening bootstrap.

Operator retry and lock diagnosis belong in [Troubleshooting: setup configure fails or appears locked](troubleshooting.md#setup-configure-fails-or-appears-locked). The [NDJSON stream contract](#ndjson-stream-contract) above owns request completion/failure and lock-contention responses.

### KV State Management

The following KV keys are written during setup. All keys use the `setup:` prefix.

| KV Key | Written by | Value |
|---|---|---|
| `setup:complete` | finalize | `"true"` |
| `setup:account_id` | finalize | Cloudflare account ID |
| `setup:r2_endpoint` | finalize | `https://{accountId}.r2.cloudflarestorage.com` |
| `setup:completed_at` | finalize | ISO 8601 timestamp |
| `setup:custom_domain` | post-step-5 | Lowercased custom domain |
| `setup:allowed_origins` | post-step-5 | JSON array of origin suffix patterns |
| `setup:onboarding_landing_page` | post-step-5 | `"active"` or `"inactive"` |
| `setup:configuring` | configure task | Compatibility/status timestamp only; best-effort deletion on settlement, never admission authority |
| `setup:access_aud` | step 5 | Primary Access audience tag |
| `setup:access_aud_list` | step 5 | JSON array of audience tags |
| `setup:access_app_id` | step 5 | Access application ID |
| `setup:access_group_admin_id` | step 5 | Admin Access group ID |
| `setup:access_group_user_id` | step 5 | User Access group ID |
| `setup:access_group_admin_name` | step 5 | Admin group name (`{worker}-admins`) |
| `setup:access_group_user_name` | step 5 | User group name (`{worker}-users`) |
| `setup:auth_domain` | step 5 | Access organization auth domain |
| `setup:turnstile_site_key` | step 6 | Turnstile widget site key |
| `setup:turnstile_secret_key` | step 6 | Turnstile widget secret |
| `setup:idp_list` | step 5 | JSON array of IdP objects (id, type, name) |

User records are stored separately under `user:{email}`. Setup writes `addedBy` and `role` (`"admin"` or `"user"`). Setup and Administration → Access set `addedAt` only for new accounts. Reconfiguration preserves existing dates without filling in missing ones.

Ordinary non-SaaS nonadmin records omit stored tier fields; reader defaults do not imply those fields were persisted. Non-SaaS admins also store `subscriptionTier: "unlimited"` and legacy `accessTier: "advanced"`; SaaS setup merges existing records and writes both tier fields as `"unlimited"`. Usage tracking data is stored at `timekeeper:{bucketName}`. Tier configuration is at `tiers:config`.

### Authentication

**First-time setup**

When `setup:complete` is not set in KV, all setup endpoints are publicly accessible. This is necessary for bootstrapping -- no Access application exists yet to authenticate against.

**Subsequent reconfiguration**

Once `setup:complete` is `"true"`, the conditional auth middleware requires:

1. Valid authentication (CF Access JWT or OIDC session cookie, verified by `authMiddleware`).
2. The authenticated user must have the `admin` role (enforced by `requireAdmin`).

This applies to `POST /api/setup/configure`, `GET /api/setup/detect-token`, and `GET /api/setup/prefill`. The `GET /api/setup/status` endpoint is always public.

### Helper Endpoints

**`GET /api/setup/status`**

Always public. Returns whether setup is complete, the custom domain when configured, and deploy-time SaaS, Enterprise, and Onboarding mode flags. <!-- @impl: src/routes/setup/handlers.ts::default -->

```json
{"configured": true, "customDomain": "claude.example.com", "saasMode": false, "enterpriseMode": false, "onboardingMode": true}
```

**`GET /api/setup/detect-token`**

Checks whether `CLOUDFLARE_API_TOKEN` is present in the environment, verifies it against the Cloudflare API, and returns account info.

```json
{"detected": true, "valid": true, "account": {"id": "abc123", "name": "My Account"}}
```

**`GET /api/setup/prefill`**

Provider prefill carries `githubProviderType`, `githubAppClientId`, `githubOauthClientId`, and Boolean `githubAppClientSecretSet` / `githubOauthClientSecretSet` flags, never either secret. The flags report stored presence, not a new credential-validation probe ([REQ-GITHUB-008](../../sdd/spec/github.md#req-github-008-enterprise-github-provider-configuration-via-setup)).

Best-effort prefill for the setup form. Reads existing admin and user lists from Cloudflare Access groups (scoped by worker name). Does not prefill the custom domain.

SaaS returns empty group arrays. Non-SaaS Access-group excerpt:

```json
{"adminUsers": ["alice@example.com"], "allowedUsers": ["bob@example.com"]}
```

Enterprise configure/prefill uses `dynamicRoutes` for the catalog; Configure rejects an absent or empty enterprise catalog with 400 before KV writes. Prefill is read-only: it initializes the route catalog to `[]` and the default route to `null`, reads the catalog first, and retains a successfully read catalog if the subsequent default-route read throws. This fallback handles read or parse failures; it does not validate a stored value that parses successfully into the wrong shape. <!-- @impl: src/routes/setup/handlers.ts::handlers.get('/prefill', --> Gateway prefill carries non-secret `aigGatewayUrl`, optional `aigGatewayId` and masked-presence `aigTokenSet`, never its token; absent storage reports unset/empty. These Gateway fields are omitted outside enterprise mode ([REQ-ENTERPRISE-012](../../sdd/spec/setup.md#req-enterprise-012-setup-configured-dynamic-route-catalog-and-access-group-list), [REQ-ENTERPRISE-017](../../sdd/spec/setup.md#req-enterprise-017-ai-gateway-configured-in-the-setup-wizard)).

`r2SseDisabled` and `downloadsDisabled` are enterprise-only Setup booleans round-tripped by prefill. Their `configure_r2_sse` / `configure_downloads_disabled` steps store `'active'`/`'inactive'`; non-enterprise configure never writes them, and prefill omits them. Download-disable prefill is true for active stored policy and false when absent ([REQ-ENTERPRISE-018](../../sdd/spec/storage.md#req-enterprise-018-governed-mode-toggle-and-configuration-surface), [REQ-ENTERPRISE-309](../../sdd/spec/setup.md#req-enterprise-309-configure-view-only-storage)).

Under `ENTERPRISE_MODE` the response additionally carries the stored enterprise configuration for wizard round-trip: Access groups, route catalog, context windows, capability-profile assignments, masked token flags, and toggles. Legacy GLM/Kimi assignments are surfaced as unpersisted migration proposals; GPT-OSS is surfaced unresolved rather than silently activated. The response also includes `activeAgents` (the stored coding-agent selection intersected with installed CLIs, or every installed capable agent when absent/invalid) and `configurableAgents` (the build-installed subset of the governable `copilot`, `pi` universe); both agent fields are omitted outside enterprise mode ([REQ-ENTERPRISE-025](../../sdd/spec/setup.md#req-enterprise-025-active-coding-agents-configured-in-the-setup-wizard), [REQ-ENTERPRISE-031](../../sdd/spec/models-and-routing.md#req-enterprise-031-enterprise-pi-capability-profile-administration), [REQ-AGENT-123](../../sdd/spec/agents.md#req-agent-123-installed-agent-runtime-availability)).

Enterprise prefill excerpt:

```json
{"adminUsers":["alice@example.com"],"allowedUsers":[],"dynamicRoutes":["development"],"routeContextWindows":{"development":262144},"routeReasoningProfiles":{},"reasoningMigration":{"persisted":false,"errors":[{"code":"legacy_profile_unresolved","route":"development","message":"GPT-OSS tool replay is unsupported; select another profile"}]},"activeAgents":["pi"],"configurableAgents":["copilot","pi"]}
```

### Rate Limiting

| Endpoint | Window | Max requests | Key prefix |
|---|---|---|---|
| `/api/setup/configure` | 60 s | 5 | `setup-configure` |
| `/api/setup/status` | 60 s | 30 | `setup-status` |
| `/api/setup/detect-token` | 60 s | 10 | `setup-detect-token` |
| `/api/setup/prefill` | 60 s | 10 | `setup-prefill` |

Note: `/api/setup/detect-token` and `/api/setup/prefill` are also subject to the shared `setupRateLimiter` (5/min, key prefix `setup-configure`) applied as middleware. The effective limit is 5/min for these endpoints during the setup flow.

## Storage (R2 File Browser)

| Method | Path | Auth | Implements | Description |
|--------|----------|------|------------|-------------|
| GET | `/api/storage/browse` | Session cookie | [REQ-STOR-007](../../sdd/spec/storage.md#req-stor-007-web-file-browser) | Return one page of objects and directory prefixes. For a truncated result with `nextContinuationToken`, request the next page with the same `prefix` and that value as `continuationToken`. |
| POST | `/api/storage/upload` | Session cookie | [REQ-STOR-007](../../sdd/spec/storage.md#req-stor-007-web-file-browser) AC2 | Upload file |
| GET | `/api/storage/download` | Session cookie | [REQ-STOR-007](../../sdd/spec/storage.md#req-stor-007-web-file-browser), [REQ-SEC-013](../../sdd/spec/security.md#req-sec-013-content-disposition-hardening-on-downloads), [REQ-ENTERPRISE-019](../../sdd/spec/storage.md#req-enterprise-019-view-only-storage-download-disable) | Download file as an attachment; with `?disposition=inline` serves it inline for in-browser viewing (XSS-safe content-type + nosniff). View-only storage on: attachment `403 DOWNLOADS_DISABLED`, non-viewable blob `403` even inline |
| POST | `/api/storage/delete` | Session cookie | [REQ-STOR-007](../../sdd/spec/storage.md#req-stor-007-web-file-browser) | Delete keys and/or prefixes in one request. Send literal `%` as `%25` for [names up to 1,024 characters](../../sdd/spec/storage.md#req-stor-267-standalone-storage-selection). The response separates confirmed keys, completed prefixes with counts, and errors. A prefix error does not undo earlier deletions. |
| GET | `/api/storage/preview` | Session cookie | [REQ-STOR-007](../../sdd/spec/storage.md#req-stor-007-web-file-browser) | Preview recognized text inline only for a successful GET of at most 1 MiB. Oversized or non-text objects return `type: "binary"` metadata without `content`. When an oversized stream has no reliable length, its reported size is a lower bound. |
| GET | `/api/storage/stats` | Session cookie | [REQ-STOR-006](../../sdd/spec/storage.md#req-stor-006-storage-quota-enforced-per-tier-at-session-start), [REQ-STOR-014](../../sdd/spec/storage.md#req-stor-014-r2-storage-stats-caching) | Bucket counts, bytes and quota; optional `folderTotals` keyed by exact prefix with `count` and `sizeBytes` from the same scan (60s KV cache, refreshes from R2 on miss/stale) |
| POST | `/api/storage/seed/getting-started` | Session cookie | [REQ-STOR-009](../../sdd/spec/storage.md#req-stor-009-getting-started-docs-auto-seeded-on-first-session), [REQ-AGENT-032](../../sdd/spec/agents.md#req-agent-032-starter-documentation-manually-recreatable-from-settings) | Seed tutorial docs; requested by Recreate starter documentation; [storage-seed rate limit](../../sdd/spec/security.md#req-sec-019-per-endpoint-rate-limit-policy) |
| POST | `/api/storage/seed/agent-configs` | Session cookie | [REQ-AGENT-011](../../sdd/spec/agents.md#req-agent-011-agent-skills--rules-manually-recreatable-from-settings) (explicit rescue); [REQ-STOR-024](../../sdd/spec/storage.md#req-stor-024-managed-release-application) (managed application) | Recreate AI agent skills & rules (overwrites every desired path and respects session mode); [storage-seed rate limit](../../sdd/spec/security.md#req-sec-019-per-endpoint-rate-limit-policy) |
| POST | `/api/storage/seed/agent-configs/upgrade` | Session cookie | [REQ-STOR-033](../../sdd/spec/storage.md#req-stor-033-managed-release-delta-planning-and-resume), [REQ-STOR-034](../../sdd/spec/storage.md#req-stor-034-observational-managed-reconciliation-progress-writes), [REQ-STOR-035](../../sdd/spec/storage.md#req-stor-035-managed-reconciliation-cleanup-and-finalization), [REQ-AGENT-049](../../sdd/spec/agents.md#req-agent-049-auto-upgrade-preseed-on-release) | Dashboard-owned automatic reconcile; managed releases use a direct delta or marker-resumable full target and return matching completion progress when available, while baked upgrades keep their existing reconcile behavior |
| POST | `/api/storage/upload/initiate` | Session cookie | [REQ-STOR-008](../../sdd/spec/storage.md#req-stor-008-multipart-upload-for-large-files) | Initiate multipart upload |
| POST | `/api/storage/upload/part` | Session cookie | [REQ-STOR-008](../../sdd/spec/storage.md#req-stor-008-multipart-upload-for-large-files) | Upload a single part (`content` is base64 in a JSON body). The 100 MiB limit applies to the encoded request, not the decoded part. |
| POST | `/api/storage/upload/complete` | Session cookie | [REQ-STOR-008](../../sdd/spec/storage.md#req-stor-008-multipart-upload-for-large-files) | Complete the admitted upload. An unknown or stale ID returns `409 MULTIPART_RESTART_REQUIRED` without deleting parts. A lost or unverifiable provider result retains a pending-completion fence. |
| POST | `/api/storage/upload/abort` | Session cookie | [REQ-STOR-008](../../sdd/spec/storage.md#req-stor-008-multipart-upload-for-large-files) | Request abort by object key and upload ID. Only recovery matching the stored pending completion treats R2's definitive `404` as confirmed absence. |
| GET | `/api/storage/upload/recovery` | Mode-aware active-user auth | [REQ-STOR-008](../../sdd/spec/storage.md#req-stor-008-multipart-upload-for-large-files) | `200`: the bucket’s pending `{key, uploadId}` or `null`, with `Cache-Control: no-store`. No transfer or mutation. |
| POST | `/api/storage/upload/recovery` | Mode-aware active-user auth, [CSRF](#shared-write-csrf) | [REQ-STOR-008](../../sdd/spec/storage.md#req-stor-008-multipart-upload-for-large-files) | Send the exact `{key, uploadId}` from GET; do not decode the key again. `200 {success: true}` confirms abort or provider absence. A mismatch returns `409 MULTIPART_RECOVERY_CHANGED` before provider I/O. |

Multipart schemas and part-size envelope are unchanged. Initiation records a bucket-owner/key/regime/generation-bound ID; platform phases serialize with migration at the existing bucket DO. Unknown, legacy or stale part/completion IDs return `409 MULTIPART_RESTART_REQUIRED` without deleting parts. Lost, malformed or unverifiable completion retains a durable pending fence and blocks migration. Explicit matching abort can recover that fence during migration but still passes the managed-mutation guard. Provider acceptance or definitive 404 absence confirms recovery. <!-- @impl: src/routes/storage/upload.ts::performBucketMultipart --> Ordinary abort still rejects non-2xx. Provider migration cleanup is capped at 100 uploads without continuation, fails closed on discovery/abort failure, and is not universal external-upload tracking. Direct R2 writers require maintenance quiescence; dual-regime reads remain independent safeguards.

## Preferences

| Method | Path | Auth | Implements | Description |
|--------|------|------|------------|-------------|
| GET | `/api/preferences` | Session cookie | [REQ-SETUP-039](../../sdd/spec/setup.md#req-setup-039-account-appearance), [REQ-AGENT-338](../../sdd/spec/agents.md#req-agent-338-personal-dashboard-tips), [REQ-ENTERPRISE-001](../../sdd/spec/subscription.md#req-enterprise-001-enterprise_mode-forces-unlimited-tier-and-pro-mode), [REQ-SESSION-016](../../sdd/spec/session-lifecycle.md#req-session-016-user-timezone-propagated-from-preferences-to-container-env) (storage context), [REQ-SESSION-014](../../sdd/spec/session-lifecycle.md#req-session-014-user-configurable-auto-sleep-timeout-in-settings) AC5/AC7, [REQ-IDE-048](../../sdd/spec/browser-ide.md#req-ide-048-default-workspace-and-dashboard-owned-vs-code-sessions) (creation context) | Return the signed-in user’s preferences, current tips policy and effective enterprise session mode. Omit `appearance` when personal overrides are disabled. Omit legacy presets and the internal reconciliation journal. <!-- @impl: src/routes/preferences.ts::app.get('/', --> |
| PATCH | `/api/preferences` | Session cookie | [REQ-SETUP-039](../../sdd/spec/setup.md#req-setup-039-account-appearance), [REQ-AGENT-338](../../sdd/spec/agents.md#req-agent-338-personal-dashboard-tips), [REQ-MEM-011](../../sdd/spec/memory.md#req-mem-011-session-mode-storage-resolution-and-propagation), [REQ-SESSION-016](../../sdd/spec/session-lifecycle.md#req-session-016-user-timezone-propagated-from-preferences-to-container-env), [REQ-SESSION-014](../../sdd/spec/session-lifecycle.md#req-session-014-user-configurable-auto-sleep-timeout-in-settings) AC4/AC7, [REQ-ENTERPRISE-001](../../sdd/spec/subscription.md#req-enterprise-001-enterprise_mode-forces-unlimited-tier-and-pro-mode), [REQ-IDE-048](../../sdd/spec/browser-ide.md#req-ide-048-default-workspace-and-dashboard-owned-vs-code-sessions), [REQ-AGENT-249](../../sdd/spec/agents.md#req-agent-249-session-mode-seed-reconciliation) | Send `appearance` separately; success returns only the `appearance` field. General edits strictly validate, merge and persist supplied fields, reconcile agent configs after a mode change and return effective general preferences. Limited to 20 requests/minute per rate-limit key. |
| GET | `/api/preferences/tours` | Session cookie | [REQ-TERM-058](../../sdd/spec/terminal.md#req-term-058-account-tour-progress) | Read [account tour progress](#guided-tour-progress) (200, `Cache-Control: private, no-store`). <!-- @impl: src/routes/preferences.ts::app.get('/tours', --> |
| PATCH | `/api/preferences/tours` | Session cookie | [REQ-TERM-058](../../sdd/spec/terminal.md#req-term-058-account-tour-progress) | Apply one [tour command](#guided-tour-progress) (204, no body). <!-- @impl: src/routes/preferences.ts::app.patch('/tours', --> |

For an appearance PATCH, send only `appearance` with a nonempty subset of `accentColor` (`#RRGGBB`), [`fontFamily`](#branding-font-ids) and `uiScale` (80, 90, 100, 110 or 120). Omitted choices stay unchanged. Send `{"appearance":null}` to clear all three. Mixing appearance with another preference returns 400. Disabled overrides reject edits and resets with 403. <!-- @impl: src/routes/preferences.ts::UpdatePreferencesBody --> <!-- @impl: src/lib/branding.ts::appearancePatch --> <!-- @impl: src/routes/preferences.ts::app.patch('/', -->

`UserPreferences` fields:

| Field | Contract |
|---|---|
| `appearance` | When enabled, GET and appearance PATCH return the account’s explicit choices, or `{}` after Reset. Missing choices inherit current Branding defaults. <!-- @impl: src/lib/branding-storage.ts::readAppearance --> <!-- @impl: web-ui/src/lib/brand.ts::effectiveAppearance --> |
| `lastAgentType` | Optional `AgentType`; last selected agent. |
| `workspaceSyncEnabled` | Boolean, default `false`; workspace sync toggle. |
| `showTips` | Optional boolean. PATCH saves an explicit [dashboard tips choice](../../sdd/spec/agents.md#req-agent-338-personal-dashboard-tips) for the signed-in user. Omission preserves their choice. GET and PATCH omit reset choices so the dashboard inherits the deployment default. |
| `tipsDefault`, `tipsRevision` | Read-only Branding default and reset revision. GET always returns both. PATCH returns them when saving or reading a tips choice. Never send either field in PATCH. |
| `fastStartEnabled` | Boolean, default `true`; maps to `FAST_CLI_START` in the container DO. See [Fast Start](container.md#fast-start). |
| `strictGraphValidation` | Optional boolean, default `false`. The owner’s [task graph lock](preseed.md#task-validation-acceptance) applies on the next session start, only while Validator is active. <!-- @impl: src/routes/preferences.ts::GeneralPreferencesBody --> <!-- @impl: src/routes/container/lifecycle.ts::strictGraphValidation --> <!-- @impl: preseed/agents/pi/extensions/todo-validator/index.ts::taskPolicy --> |
| `sessionMode` | Optional `SessionMode`; default or advanced. Changes trigger `reconcileAgentConfigs(overwrite: true, cleanup: true)`. Under `ENTERPRISE_MODE`, GET and general PATCH responses report `'advanced'` regardless of the stored value (computed via `withEffectiveSessionMode`, not persisted); see [REQ-ENTERPRISE-001](../../sdd/spec/subscription.md#req-enterprise-001-enterprise_mode-forces-unlimited-tier-and-pro-mode) AC2. |
| `defaultWorkspace` | `terminal` or `vscode`; defaults to `terminal`. VS Code requires Advanced entitlement. Switching to Standard atomically stores `sessionMode: 'default'` and `defaultWorkspace: 'terminal'`; existing session snapshots are unchanged. See [REQ-IDE-048](../../sdd/spec/browser-ide.md#req-ide-048-default-workspace-and-dashboard-owned-vs-code-sessions). |
| `sleepAfter` | Optional `SleepAfterOption`; auto-sleep duration. See [Auto-sleep](container.md#auto-sleep-configurable-sleepafter). |
| `userTimezone` | Optional valid IANA timezone, max 64 chars; invalid zones return `ValidationError`. |
| `lastPreseedHash` | Optional SHA-256 prefix of preseed content at last successful reconcile; compared on dashboard load to detect release upgrades. |

`userTimezone` is validated by `Intl.DateTimeFormat` round-trip, persisted to DO storage, and forwarded to the container as `USER_TIMEZONE`; it takes effect on the next session start so memory-capture filenames reflect the user's local time. See [REQ-SESSION-016](../../sdd/spec/session-lifecycle.md#req-session-016-user-timezone-propagated-from-preferences-to-container-env) and [REQ-MEM-001](../../sdd/spec/memory.md#req-mem-001-conversation-context-automatically-captured-to-vault) AC4.

`PATCH /api/preferences` accepts optional `defaultPiSurface: 'chat' | 'terminal'`; omitting it preserves the stored value. GET and general PATCH return it when set. It is not a workspace type or permission to change the running writer. See [REQ-AGENT-276](../../sdd/spec/agents.md#req-agent-276-vibe-and-code-workspace-preference). <!-- @impl: src/routes/preferences.ts::mergePreferences -->

When `sessionMode` changes, `PATCH /api/preferences` seeds the correct preseed set for the new mode. Without a managed environment, reconciliation failure is nonfatal and does not block the preference save. Managed reconciliation failures propagate. On non-conflict failure, the Worker attempts to restore prior preferences without discarding the target journal; a rollback read or write failure is logged without replacing the original reconciliation error. Conflicts preserve newer preferences without publishing stale applied state. See [REQ-AGENT-249](../../sdd/spec/agents.md#req-agent-249-session-mode-seed-reconciliation) AC1/AC2/AC4/AC5. `lastPreseedHash` supports release-upgrade detection; see [REQ-AGENT-049](../../sdd/spec/agents.md#req-agent-049-auto-upgrade-preseed-on-release).

In enterprise mode, GET and general PATCH report `sessionMode` as `'advanced'`. GET computes that value through `withEffectiveSessionMode` without persisting it.

`PATCH` also coerces a supplied `sessionMode` to stored `'advanced'`, so a stale client cannot persist a downgrade or reconcile a live bucket to default mode. Omitting `sessionMode` leaves the stored preference unchanged. This keeps advanced-gated Browser IDE and Vault controls visible for JIT-provisioned enterprise users. See [REQ-ENTERPRISE-001](../../sdd/spec/subscription.md#req-enterprise-001-enterprise_mode-forces-unlimited-tier-and-pro-mode) AC2.

### Guided tour progress

Both methods ([REQ-TERM-058](../../sdd/spec/terminal.md#req-term-058-account-tour-progress)) require an authenticated, active account (401 without authentication, 403 for pending access). The server derives the owner from the session. GET returns `{"automatic":true,"tours":{}}` by default. Each entry maps a tour ID to its current step, `completed` or `dismissed`. An absent entry means not started.

Send PATCH as JSON with `X-Requested-With: XMLHttpRequest`. Choose exactly one command:

- `{"automatic":false}` disables automatic starts without clearing steps. Send `true` to enable them.
- `{"tour":"dashboard","step":"create"}` updates just that tour. Valid IDs are `dashboard`, `vibe`, `code`, `tasks`, `storage`, `github`, `switcher`, `vscode`, `settings` and the [enumerated Operator tour IDs](../../src/lib/guided-tours.ts), such as `operator-runs` and `operator-review`. Use one slot per view, never per record.
- `{"reset":true}` removes all tour entries and the automatic preference, restoring the defaults. Guided Setup, dashboard tips and other preferences stay unchanged.

Steps match `^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$` and have at most 48 characters. The API checks syntax, not membership in the current UI catalogue. Invalid IDs, malformed steps, extra fields (including an owner) and mixed commands return 400 without changes. [D1 migration 0017](../../migrations/usage/0017_guided_tours.sql) gives the switch and each tour separate rows per account. Account deletion removes that owner’s rows. See [Guided Tours](terminal-and-ide.md#guided-tours) for replay and authoring.

## Public (Onboarding)

GET `/public/onboarding-config`, POST `/public/waitlist` (rate limited; onboarding mode only)

## Public (Landing)

The landing contact surface ([REQ-LANDING-002](../../sdd/spec/landing.md#req-landing-002-demo-request-contact-pipeline)). Both endpoints are gated on SaaS **or** onboarding mode and return `404` when neither is active. Enterprise alone is private, but combined Enterprise/public flags do not override this predicate.

### Contact relay acceptance

For REQ-LANDING-002 AC2/AC4/AC5/AC7, separately authorize contact submissions, provider calls and delivery to existing disposable admin inboxes. Check contact availability on approved SaaS/onboarding targets and 404 where neither public flag is active (including Enterprise-only); waitlist stays onboarding-only. Submit one non-sensitive valid inquiry through Turnstile. Inspect all configured admin deliveries: reply-to must be the submitter, and user markup must render escaped, never execute.

Trace the current contact handler and limiter/email calls to verify content is not stored and only limiter bookkeeping reaches KV. Include accepted-contact and verification-failure logging: application diagnostics contain no submission fields, including email (full or masked) and topic. The source-level logging regression checks this minimization; it does not establish deployed log settings, production-log contents or email delivery. Delivery alone cannot prove non-persistence. Pass only if every branch and storage sink preserves these privacy/abuse boundaries. Missing safe inboxes or mode targets remain unverified; never email real users, replay submissions or export secrets to complete this check.

### GET `/public/contact-config`

Exposes only the public Turnstile site key for the landing form widget.

```json
{ "turnstileSiteKey": "0x4AAA..." }
```

`turnstileSiteKey` is `null` when no site key is configured.

### POST `/public/contact`

Demo-request submission: Turnstile-verified, relayed to all admin users as email (reply-to set to the submitter), and **never persisted** — the only KV writes on this path are rate-limiter bookkeeping. Accepted-contact and verification-failure application logs omit submission fields, including email (full or masked) and topic. Rate-limited to **5 requests/minute per client IP** (`contact-submit` bucket).

Request body (JSON):

| Field | Type | Constraints |
|-------|------|-------------|
| `name` | string | required, 1–100 chars |
| `email` | string | required, valid email, ≤254 chars |
| `company` | string | optional, ≤200 chars (omitted from payload when blank) |
| `topic` | string | required, one of the shared `CONTACT_TOPICS` enum (`src/lib/contact-topics.ts`) |
| `message` | string | required, 10–4000 chars |
| `turnstileToken` | string | required (Turnstile widget token) |

Responses:

- `200` — `{ "success": true }` on accepted submission.
- `400` — `VALIDATION_ERROR`: malformed body, a field failing the constraints above, **or** an unsuccessful Turnstile verdict (`CAPTCHA verification failed`). A non-2xx Turnstile reply is also treated as an unsuccessful verdict.
- `429` — rate limit exceeded (5/min).
- `500` — a Turnstile transport or JSON-decoding error reaches the Worker error handler; no email is sent. This is not a CAPTCHA validation verdict.
- `502` — `CONTACT_EMAIL_FAILED`: the Resend outbound relay returned a non-2xx response (retryable).
- `503` — `CONTACT_NOT_CONFIGURED` / `CONTACT_NO_ADMIN_RECIPIENT`: Turnstile/Resend secrets absent or no admin recipient configured (same degradation contract as the waitlist).
- `404` — neither SaaS nor onboarding mode is active.

## Health

| Method | Path | Auth | Implements | Owner | Contract |
|---|---|---|---|---|---|
| GET | `/api/health` | Public | — | Worker | `{ "status": "ok", "timestamp": "..." }` <!-- @impl: src/index.ts::app --> |
| GET | `/api/container/health` | Session cookie | [REQ-SESSION-017](../../sdd/spec/session-lifecycle.md#req-session-017-container-health-and-startup-status-api) AC1 | Container status route | `{ success, containerId, container }`; `container` is the private host-health observation <!-- @impl: src/routes/container/status.ts::app --> |
| GET | private host `/health` | Anonymous minimal response; lifecycle Bearer for rich health | [REQ-SEC-022](../../sdd/spec/security.md#req-sec-022-container-proxy-bearer-validation) AC3 | Host runtime | Rich host readiness, sync, prewarm, and metric observations; not a public Worker route <!-- @impl: host/src/request-router.ts::createRequestHandler --> |

There is no public `/health` alias, and `/api/health` does not proxy the container. Use `/api/container/health` for an authenticated session-specific observation. Pass `inventory=defer` to omit the workspace inventory scan when only live health or sync status is needed.

Anonymous GET `/health` returns only `{ "status": "healthy" }` before protected reads; an invalid supplied bearer is denied. `/activity` requires the lifecycle bearer before heartbeat mutation. Current metrics collection uses authenticated `/internal/runtime-observation`, not `/activity` or `/health`. The authenticated private host `/health` body contains:

| Field | Meaning |
|---|---|
| `status` | Host health state (`healthy` on a successful response) |
| `sessions` | Current host terminal-session count |
| `uptime` | Host process uptime in seconds |
| `syncStatus` / `syncError` / `userPath` | Current synchronization observation and local user path |
| `restoreWarning` | Optional warning about omitted files or unavailable restore status; independent of the sync result |
| `prewarmReady` | Whether agent prewarm reached readiness |
| `initFlagObserved` | Whether the container init-complete flag was observed |
| `requiredRestoreVerified` | Whether the Host has a successful required R2 restore receipt for this boot, independent of subsequent saves. `false` means no receipt, including when no restore is required. <!-- @impl: host/src/request-router.ts::createRequestHandler --> |
| `terminalServiceReady` | Whether the terminal service is ready |
| `cpu` / `mem` / `hdd` | Host metric observations |
| `timestamp` | Response-generation time in ISO-8601 form |

`prewarmReady: false` together with `initFlagObserved: false` means the init-complete flag was never observed. See [Container Startup](container.md#startup-sequence) and [Troubleshooting](troubleshooting.md#container-stuck-at-waiting-for-services) for diagnosis.

<a id="private-runtime-observation"></a>
### GET `/internal/runtime-observation`

**Authentication:** Lifecycle bearer. This is a private host route, not a public Worker endpoint.

**Request:** Optional `inventory` query selector; no request body.

**Response:** `200` with the fields for the selected mode:

| Query | Response |
|---|---|
| None | Runtime metrics and readiness, with `workspaceRepos` when the bounded inventory is reported. |
| `inventory=defer` | Runtime metrics and readiness plus `workspaceInventoryReady`; omits `workspaceRepos`. |
| `inventory=only` | `workspaceRepos` when available, otherwise `{}`. No metrics or `observedAt`. |

An ordinary or `inventory=defer` observation may include private `hermesRestoredSnapshot`. It is the exact launch receipt after verified reseed and successful scoped upload, or after restart verifies the restored baseline and all four files against the receipt’s saved replacement proof. It is omitted for inventory-only observations or when that proof is absent or mismatched. The Worker consumes the matching receipt in its generation-fenced projection; it is not a public session-status field. See [REQ-MEM-044 AC6–7](../../sdd/spec/memory.md#req-mem-044-consolidate-hermes-on-graceful-shutdown). <!-- @impl: entrypoint.sh::persist_pi_hermes_memory --> <!-- @impl: entrypoint.sh::restored_replacement_matches --> <!-- @impl: src/lib/session-repository.ts::project -->

**Errors:** `401` for a missing or invalid bearer; `503` if the host auth token is not configured. <!-- @impl: host/src/auth-check.ts::checkContainerAuth -->

**Source:** Host runtime request router. <!-- @impl: host/src/request-router.ts::createRequestHandler -->

**Implements:** [REQ-SESSION-020](../../sdd/spec/session-lifecycle.md#req-session-020-runtime-observation-is-bounded-and-projected-once) AC1 and AC6.

Legacy hosts may ignore either selector. The coordinator uses only the first response for metrics. A readiness hint or legacy bundled array triggers the [inventory eligibility check](container.md#runtime-recovery-and-status), not an automatic write. Current hosts can report an empty array after a completed scan and omit inventory after an incomplete one. Omission leaves tracking unchanged. During mixed-image rollout, an eligible legacy response can still return a partial array that replaces tracking. <!-- @impl: src/container/container-metrics.ts::collectMetrics --> <!-- @impl: host/src/metrics.ts::collectWorkspaceRepos -->

---

<a id="specification-coverage"></a>
## Requirement and Source Map

Exhaustive requirement status remains in the active SDD domains. Endpoint rows carry clause-local `Implements` links; this map identifies each resource family's authoritative handler and contract owner without duplicating a selective coverage ledger.

| Resource family | Handler/source owner | Normative domains | Specialist documentation |
|---|---|---|---|
| Sessions and container lifecycle | `src/routes/session/`, `src/routes/container/` | Session Lifecycle, Operations | [Container](container.md), [Storage & Sync](storage-and-sync.md) |
| Terminal and Browser IDE | Worker proxy routes plus private host request router | Terminal, Browser IDE | [Container](container.md), [Terminal & IDE](terminal-and-ide.md) |
| Vault and storage | `src/routes/vault/`, `src/routes/storage/` | Vault, Storage, Security | [Vault](vault.md), [Storage & Sync](storage-and-sync.md) |
| Users, authentication, usage, and billing | auth/user/billing routes plus Timekeeper | Authentication, Subscription | [Identity & Access](authentication.md), [Billing](billing.md) |
| Provider integrations and credentials | GitHub/Cloudflare/deploy-key/LLM-key routes | GitHub, Agents, Security | [Security](security.md), [Configuration](configuration.md) |
| Setup and discovery | setup/public/discoverability routes | Setup, Landing, Operations | [Configuration](configuration.md), [Architecture](architecture.md) |

Grouped endpoint tables are valid contract records when their resource section declares the shared handler and the row provides method/path, authentication, requirement, and observable contract. Complex request/response/error schemas remain expanded directly below their route group.

---

## Related Documentation

- [Authentication](authentication.md#three-tier-auth-middleware) - Auth middleware details
- [Security](security.md#rate-limiting) - Rate limits per endpoint
- [Configuration](configuration.md#worker-environment) - Environment variables
