# Storage & Sync

R2 persistence, bidirectional home synchronization, durable managed-resource reconciliation, storage quotas, and conflict recovery.

**Audience:** Operators, Developers

**Owns:** R2/local authority, sync scope, cadence, conflict handling, recovery order, final persistence drain, and encryption-regime reconciliation. **Does not own:** endpoint envelopes, quota pricing, deployment procedure, or UI implementation.

---

## Contents

- [Data Model and Boundaries](#data-model-and-boundaries)
- [Synchronization Lifecycle](#synchronization-lifecycle)
- [Conflict Resolution](#conflict-resolution)
- [Failure Diagnosis and Recovery](#failure-diagnosis-and-recovery)
- [File Browser](#file-browser-req-stor-016)
- [Storage verification](#storage-verification)
- [Storage manual acceptance procedures](#storage-manual-acceptance-procedures)
- [Requirement and Source Map](#requirement-and-source-map)
- [Managed-Resource Sync Policy](#managed-resource-sync-policy-req-stor-031)
- [Performance Characteristics](#performance-characteristics)
- [Encryption-Regime Alias](#encryption-regime-alias)
- [Related Documentation](#related-documentation)

## Data Model and Boundaries

<a id="storage-quota-req-stor-006-req-stor-014"></a>
### Storage Quota (REQ-STOR-006, REQ-STOR-014)

Per-user bucket identities are serialized by a bucket-keyed Durable Object rather than inferred solely from a lossy email slug. The Durable Object is the sole ownership authority; authenticated requests do not project ownership to a same-key KV record. Unambiguous legacy buckets remain stable, later collisions receive deterministic digest-suffixed names, and ambiguous legacy collisions are blocked pending operator resolution ([REQ-STOR-001](../../sdd/spec/storage.md#req-stor-001-dedicated-per-user-r2-bucket) AC1/AC4). <!-- @impl: src/lib/access.ts::resolveBucketName -->

Per-user R2 storage is capped by `maxStorageBytes` in `SubscriptionTierConfig`. R2 has no native per-bucket quota - enforcement is in application code.

**Tier defaults:** Configurable per tier in admin Subscription Management panel (Storage Quota field, in MB). Custom tier defaults to unlimited.

**Enforcement:** In SaaS/non-enterprise mode, Create/New Session (`POST /api/sessions` in `crud.ts`) compares a present `storage-stats:{bucketName}` KV usage cache with the resolved finite tier quota. Only `totalSizeBytes > maxStorageBytes` rejects creation with a clear error. Missing cached usage or an unlimited resolved quota skips this gate. Freeing storage for a later creation requires authorized deletion; this is not an existing-session Start/restart check.

**Stats endpoint:** `GET /api/storage/stats` returns `maxStorageBytes` alongside usage stats. The quota is cached in KV alongside the stats (`storage-stats:{bucketName}`), so a fresh hit does not resolve tier configuration. `/stats` refreshes on a miss or when `cachedAt` is at least 60 seconds old. The KV record itself does not expire then; Create and ancillary status can still read the older aggregate until a refresh or invalidation. Frontend displays "X / Y" in the storage card. Subscribe page plan cards show storage quota in the specs line. Admin Subscription Management has an editable "Storage Quota (MB)" field per tier. Successful managed skills/rules recreation and starter documentation recreation invalidate the affected bucket's `storage-stats:{bucketName}` key before later reads.

**Storage Usage** in Code and Vibe reports the whole bucket, not the current folder. The label removes the configured worker prefix and displays the remainder or the `R2 Storage` fallback in uppercase without changing the bucket identifier. The card loads missing details when R2 is ready, even with no sessions, no GitHub connection or no browser open. Before the first result it shows loading or unavailable, not zeroes. A failed refresh preserves the last successful bucket figures. [REQ-STOR-056](../../sdd/spec/storage.md#req-stor-056-background-statistics-preserve-the-file-listing) <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @impl: web-ui/src/components/StatCards.tsx::StatCards -->

**Folder totals.** The same paginated scan and cache can supply `folderTotals` on `/api/storage/stats`. Each exact, case-sensitive prefix ending in `/` maps to `{ count, sizeBytes }` for all descendant files across pages. Zero-byte files count; zero-byte folder markers do not. Root files contribute only to the bucket total. The map contains no timestamps. It is limited to 1,024 prefixes, 1,024 UTF-8 bytes per key and 64 KiB of compact UTF-8 JSON. An invalid, incomplete or oversized map is omitted as a whole; a legacy cache hit still supplies bucket usage and quota without another scan. Ancillary session status carries only file count, folder count and bytes. [REQ-STOR-014](../../sdd/spec/storage.md#req-stor-014-r2-storage-stats-caching) <!-- @impl: src/routes/storage/stats.ts::app --> <!-- @impl: src/lib/storage-folder-totals.ts::validFolderTotals --> <!-- @impl: src/routes/session/lifecycle.ts::app -->

**What is NOT enforced:** Individual file uploads, rclone sync writes, and preseed writes are not blocked by quota. The quota is checked only at Create/New Session under the conditions above. Users can temporarily exceed their quota during an active session via rclone sync or file uploads. An overage can be caught on the next Create/New Session attempt with present cached usage and a finite quota; existing Start/restart is not gated by cached storage bytes.

**Tier config merge:** `getTierConfig()` merges stored KV tiers with hardcoded defaults via `{ ...default, ...stored }`. New fields (like `maxStorageBytes`) backfill from defaults even when KV was saved before the field existed. Admin-saved values always take priority. The admin `PUT /api/admin/tiers` Zod schema includes `maxStorageBytes` so it persists on save.

### Managed release cache and user reconciliation

Under [REQ-STOR-025](../../sdd/spec/storage.md#req-stor-025-managed-deployment-cache-migration) and [REQ-STOR-026](../../sdd/spec/storage.md#req-stor-026-managed-deployment-cache-identity), managed curation uses one deterministic deployment-level R2 bucket, separate from every user bucket. Its bounded `<sanitized-worker-name>-managed-<account-and-worker-hash>` name makes the owning deployment recognizable without giving up collision isolation. A deployment still selecting the former opaque `codeflare-managed-<hash>` name rebuilds and verifies the active release in the recognizable bucket during normal resolution, records a separate operational mapping without rewriting the trust selection, and only then empties and deletes that exact legacy bucket; a failed cleanup remains recorded for retry. <!-- @impl: src/lib/remote-curation.ts::prepareManagedCacheMigration --> <!-- @impl: src/lib/remote-curation.ts::cleanupLegacyManagedCache --> <!-- @test: src/__tests__/lib/remote-curation.test.ts -->

Signed immutable assets are content-addressed under `releases/<bundle-sha256>/`. Repository-and-key trust boundaries select them through `configs/<configuration-fingerprint>/active.json` with conditional create/update semantics. <!-- @impl: src/lib/remote-curation-cache.ts::createR2ManagedReleaseCache -->

Under [REQ-STOR-024 AC5/AC6](../../sdd/spec/storage.md#req-stor-024-managed-release-application), user reconciliation reads only verified releases from the disposable cache and never GitHub. Without prior history it can still remove exact current-release paths excluded by mode or inactive ownership; signed retirements cover globally removed paths. Arbitrary historical paths absent from available verified inventories remain undiscoverable. A cacheless disable fails before bucket mutation and retains applied state under [REQ-STOR-022](../../sdd/spec/storage.md#req-stor-022-restore-baked-state-after-disabling-curation) AC4. <!-- @impl: src/routes/storage/seed.ts::default --> <!-- @impl: src/lib/r2-seed.ts::reconcileAgentConfigs -->

A user's applied release digest, exact managed-extension-manifest digest, sequence, mode, and canonical agent projection live in preferences. Pending targets carry the same projection. Legacy records without it remain retryable and force one full pass rather than guessing what the bucket contains. <!-- @impl: src/types.ts::UserPreferences -->

The agent-config route projects one universal verified release through the deployment's `CODING_AGENTS` selection. Fingerprint planning and streamed writes share the same selected key set. <!-- @impl: scripts/ci/coding-agent-selection-core.mjs::resolveCodingAgents --> <!-- @impl: src/lib/r2-seed.ts::getSelectedManagedDocumentKeys -->

Exact paths assigned by current or available verified inventory to inactive agents are removed with ETag-conditional deletes even when their marker is absent; active and unknown historical paths keep provenance rules. The route records applied state only after selected content, required deletions, context companions, and policy verify. No user bucket is mutated while a session owns it. <!-- @impl: src/lib/r2-seed.ts::deleteExactInactiveConfigs --> <!-- @impl: src/routes/storage/seed.ts::reconcileAgentConfigsForRequest -->

### Durable seed reconciliation

Delivery selection comes from [Agent Environment / Preseed](preseed.md#runtime-delivery-pipeline). Storage owns the resulting R2 writes, cleanup preflight, provenance checks, conditional deletion, retry state, and success-only applied-state publication.

Cleanup sources have distinct scope. `getPreseedKeysNotInMode()` supplies generated keys not wanted by the target mode. The frozen `RETIRED_PRESEED_KEYS` backlog covers proven product-created keys predating provenance markers; current-target keys are excluded and generation rejects a retirement list containing a live key. Stale-marker sweeps stay inside seed-owned prefixes. Generated inventories reject duplicate target keys within a mode; variants still owned by the target mode are not cleanup candidates.

Every seed write stamps `x-amz-meta-codeflare-preseed`: baked writes use the writing build's preseed hash, while managed writes use the active release digest ([REQ-STOR-021](../../sdd/spec/storage.md#req-stor-021-managed-content-ownership)). Baked full reconciliation rewrites live keys before cleanup, so an older build marker identifies dropped product ownership within that cleanup scope. An S3 PUT replaces metadata wholesale and rclone does not send custom metadata: browser or container edits drop the marker and become user-owned. Ordinary active-agent retirement requires that ownership evidence.

A separate rule removes an exact path without a marker only when current or already-available verified inventory assigns it to an inactive deployment agent. The marker behavior was probed against real R2 before adoption; see [AD118](../decisions/README.md#ad118-seed-provenance-is-carried-in-r2-custom-metadata-verified-before-it-was-relied-on).

Listing derives two-segment prefixes from the selected seed inventory, including `.claude/skills/` and `.pi/agent/`, rather than listing entire buckets. Getting-started documents and unseeded Claude transcript/task trees (`.claude/projects/`, `.claude/todos/`) stay outside the sweep; runtime descendants under a seeded prefix can still be candidates. Known Claude plugin-cache paths are excluded before counting. Listing and bounds finish before mutation; HEAD fan-out is batched and excess candidates abort managed reconciliation without publishing partial state.

**Upgrade semantics:** the dashboard uses the dedicated automatic upgrade endpoint. Managed release planning compares the exact applied signed bundle directly with the active target. Only changed content/content-type and newly added paths are written; unchanged markerless user edits survive. Manual Recreate and mode changes overwrite every desired path.

Ordinary changed/new-path writes and full-target passes can replace markerless edits at desired paths; marker loss is not a write veto. Provenance restricts repairs added only because an interrupted target wrote the path, not ordinary planned writes. A target-digest match skips PUT only after GET verifies exact bytes and content type. New PUTs receive the same readback; successful removals receive an absence check. Mismatch leaves applied state unpublished for retry. Fresh buckets, legacy or changed projection identity, policy changes, and unavailable immutable history plan the full selected target using the same execution checks. R2 markers govern effects; expiring KV progress is display-only. <!-- @impl: src/lib/r2-seed.ts::verifyManagedDocument --> <!-- @impl: src/lib/r2-seed.ts::reconcileAgentConfigs -->

Before writes, preferences record the bounded release/mode/projection targets that may have written objects. A changed target repairs desired paths only while they carry an interrupted-target marker, and removes interrupted-only paths only with that provenance. Pending ownership survives interruption and clears with successful applied publication ([REQ-STOR-035](../../sdd/spec/storage.md#req-stor-035-managed-reconciliation-cleanup-and-finalization)).

When applied and target bundles are available, direct-delta cleanup considers applied-mode paths absent from the target. Verified inactive paths are removed regardless of marker. Active and unknown history, including signed retirements, retains Mutable or protected provenance rules. Conditional deletion preserves objects replaced after inspection. Applied release/projection identities publish only after reconciliation and final selection, mode, policy, SSE, session ownership, and migration checks.

Implements [REQ-STOR-019](../../sdd/spec/storage.md#req-stor-019-seeded-files-are-marked-and-retired-ones-are-removed), [REQ-STOR-033](../../sdd/spec/storage.md#req-stor-033-managed-release-delta-planning-and-resume), [REQ-STOR-034](../../sdd/spec/storage.md#req-stor-034-observational-managed-reconciliation-progress-writes), [REQ-STOR-035](../../sdd/spec/storage.md#req-stor-035-managed-reconciliation-cleanup-and-finalization), and [REQ-STOR-036](../../sdd/spec/storage.md#req-stor-036-managed-reconciliation-progress-reads).

### Reconciliation status and user recovery

The release status check compares the baked content hash and canonical agent projection with stored values. Managed curation additionally compares verified digest, sequence, mode and resource policy with `managedEnvironmentApplied`. Unchanged-release polls do not expand payload bytes; the five-minute resolver verifies and caches newly discovered releases. <!-- @impl: src/lib/managed-release-active.ts::getActiveManagedRelease -->

An idle mismatch uses `POST /api/storage/seed/agent-configs/upgrade`. The Worker projects the universal signed bundle through deployment selection; fingerprint planning and streamed writes use the same selected keys. Matching-identity upgrades use direct deltas; fresh buckets, legacy/changed projections, policy changes, unavailable history and manual recreation verify the full target. <!-- @impl: src/lib/remote-curation.ts::verifyManagedReleaseStream --> <!-- @impl: src/lib/r2-seed.ts::reconcileAgentConfigs --> <!-- @impl: src/routes/storage/seed.ts::reconcileAgentConfigsForRequest -->

The response returns matching completion progress when available; the next existing status poll exposes and clears finalization. Displayed reconciliation progress is observational and can regress or disappear when a later planning/writing response replaces completion counts; writing shows `UPGRADING` above an unbroken count such as `45/45`, but the next observation need not be `FINALIZING`. [Dashboard progress and response ordering](../../sdd/spec/storage.md#req-stor-260-dashboard-reconciliation-progress-and-ordering) keeps POST success from establishing applied state on its own and prevents late responses from reverting observed current or update-pending state. Finalizing is observational. Manual `POST /api/storage/seed/agent-configs` remains full-overwrite Recreate. <!-- @impl: src/routes/storage/seed.ts::reconcileAgentConfigsForRequest --> <!-- @impl: src/routes/session/lifecycle.ts::default --> <!-- @impl: web-ui/src/stores/session.ts::applyManagedReleaseBatch -->

Each `preseedUpgradeTarget` receives at most one automatic attempt per page until status reports no upgrade needed. Target-less responses share a pending episode. A new target can proceed without an intervening current observation; stale reads cannot repeat old attempts. Failure replaces New Session with **RETRY UPGRADE**, keeping the session-menu creation gate closed. Retry uses upgrade, not Recreate, with in-flight and session-ownership restrictions ([REQ-AGENT-049](../../sdd/spec/agents.md#req-agent-049-auto-upgrade-preseed-on-release)).

A square reflect-horizontal button beside Retry invokes Settings' full **Recreate Agent Skills & Rules** through the shared update guard. It appears only during Retry, retains recovery on failure, and never treats request success as applied status ([REQ-AGENT-213](../../sdd/spec/agents.md#req-agent-213-dashboard-full-recreation-recovery)).

New Session follows [REQ-AGENT-175](../../sdd/spec/agents.md#req-agent-175-environment-update-ui-lockdown); managed admission follows [REQ-STOR-259](../../sdd/spec/storage.md#req-stor-259-managed-reconciliation-admission). Current admission reads authoritative D1 lifecycle state, not a stale KV projection or whether a container happens to be awake. <!-- @impl: src/lib/session-helpers.ts::hasOwningSessionContainer -->

| Authoritative state | Managed-mutation ownership |
|---|---|
| `starting`, `running`, `unreachable`, `stopping` | Retains ownership; defer reconciliation |
| `created`, `stopped`, `error` | Does not own a workload |
| D1 lookup failure | Abort; do not treat it as an empty bucket-owner set |

Hibernation, an interrupted stop request, elapsed time, or a completed final sync alone does not establish confirmed exit. A stop retains `stopping` ownership until lifecycle authority confirms exit. Start remains blocked while release mismatch or pending reconciliation remains; Retry must complete verified effects and applied-state publication before the existing status poll reports current. Trust, rollout, destructive-mode acceptance and recovery belong to the private [Managed Environment runbook](https://github.com/nikolanovoselec/codeflare-private/blob/main/docs/operations/managed-environment.md).

### Managed-resource persistence modes

A managed path is an exact object key owned by the verified release inventory, a signed retirement tombstone, or one of Codeflare's synthetic policy files. Ordinary personal files do not become managed because they happen to sit in the same bucket. That distinction is what keeps a release update from turning into a bucket-wide cleanup.

**Mutable** is the default when managed resources are enabled but both persistence controls are off. The release provisions its current files, while rclone may persist user edits and new files normally. A later release overwrites content at paths it still manages. If a user rewrites a managed object, the rclone upload drops its Codeflare provenance marker and transfers ownership to the user. A later retirement preserves that replacement. Mutable mode has no managed-path protection or corresponding Worker denial; the ordinary persistence admission policy still applies.

**Immutable** applies when **Immutable Resources** is enabled and **Disable User Created Resources** is disabled. Current managed paths and signed retirement tombstones are exact protected paths. Personal files elsewhere continue to persist. Container filters keep routine bisync away from protected paths; if those filters are bypassed or damaged, the Worker rejects the protected R2 mutation with S3 `403`. A file at a path introduced by a later release is replaced by managed content and protected from then on.

**Exclusive** applies when **Disable User Created Resources** is enabled. Universal policy still protects exact paths and governed roots for all six agent homes, so sync cannot restore inactive content. Cleanup uses a separate selected keep-set and removes unrecognized objects only inside those governed roots after bounded prevalidation. <!-- @impl: src/lib/managed-r2-policy.ts::buildManagedR2Policy --> <!-- @impl: src/lib/r2-seed.ts::listExclusiveCleanupCandidates -->

Governed roots are derived from universal inventory, not every directory under an agent home. Recognized categories are `skills`, `extensions`, `rules`, `hooks`, `scripts`, `plugins`, `prompts`, `commands`, `agents`, and `exceptions`, under `.claude/`, `.codex/`, `.copilot/`, `.gemini/`, `.config/opencode/`, or `.pi/agent/`. A home/category root is governed only when an inventory path establishes it; use the verified policy's `resourceRoots` for the concrete release. <!-- @impl: src/lib/managed-r2-policy.ts::deriveManagedResourceRoots -->

The keep-set comprises selected managed keys, `.codeflare/managed-extensions.json`, `.codeflare/managed-paths.json`, active image context-mode companions when context mode is enabled, and Claude runtime-managed keys only when Claude is active. Directory keep-keys also preserve descendants. Root-level personal files and unrelated home paths stay outside this cleanup; keeping an object does not protect its edited bytes from a planned managed write. Enabling Exclusive is intentionally destructive inside governed roots and waits for authoritative workload ownership to clear.

**Hermes learned skills** live outside governed cleanup roots. Both Include and Exclude restore and sync their canonical `SKILL.md` files under Mutable or Immutable, even with workspace sync off. Exclusive excludes the learned root on the first restore and every upload. It still permits local learning and editing and does not delete existing copies from R2. Those copies are available again on a permitted restore. Concurrent edits use normal bisync conflict handling and may lose competing edits. See [REQ-STOR-057](../../sdd/spec/storage.md#req-stor-057-learned-skill-persistence). <!-- @impl: entrypoint.sh::HERMES_SKILL_FILTER -->

#### Release changes and retirement

Each user carries an applied release and projection identity. Matching identities use the retained release for direct delta planning, so a user may skip several releases without replaying intermediate versions. A selection, schema, or policy change runs a full selected-target pass at the same universal release.

Before the first write or delete, reconciliation classifies current and available historical inventories, lists Exclusive roots when required, deduplicates cleanup candidates, and enforces the existing bounds. Conditional per-object cleanup sends the inspected ETag and treats a provider `412` as a replacement. The fixtures cover Codeflare’s handling of that response, not provider support. Exclusive batches delete listed keys inside governed roots without an object-version condition. A concurrent write to the same key between listing and deletion can therefore be removed too. Existing ownership gates, listing bounds, and deletion confirmation still apply ([REQ-STOR-035](../../sdd/spec/storage.md#req-stor-035-managed-reconciliation-cleanup-and-finalization) AC6). <!-- @impl: src/lib/r2-seed.ts::buildReconcileCleanupPreflight --> <!-- @impl: src/lib/r2-seed.ts::deleteManagedConfigsByMarkerRules --> <!-- @impl: src/lib/r2-seed.ts::deleteExclusiveCleanupCandidates -->

Routine retirement therefore needs no hand-maintained list: remove the file from the curation manifest and publish a new release. `preseed/retired-keys.json` serves a narrower purpose. It is the cumulative backlog of proven product-created objects that predate provenance markers, plus exceptional product-generated orphans that no release comparison can own safely. The shared compiler validates that list, rejects paths that are still live, and publishes it as sorted `retiredPaths` in `seed-v1`. This frozen inventory is not independent proof of exhaustive historical unmarked-key coverage.

Protected reconciliation deletes those signed retired paths by exact name, then keeps them in `.codeflare/managed-paths.json` as tombstones. Their filter entries do not claim the files still exist. They stop an old local copy, a damaged filter, or a direct R2 request from resurrecting retired managed behavior. Signed-release Mutable reconciliation deletes a retired path only while Codeflare provenance remains, preserving a user-owned replacement. <!-- @impl: src/lib/r2-seed.ts::buildReconcileCleanupPreflight -->

The separate baked fallback's exact named cleanup includes non-target mode keys and the frozen `RETIRED_PRESEED_KEYS` backlog; it does not require a marker and cannot distinguish an edited replacement at such a key. Do not apply signed Mutable preservation to that legacy named cleanup. Current-target keys and verified prior managed keys protected during disable are excluded from baked named retirement. <!-- @impl: src/lib/r2-seed.ts::buildReconcileCleanupPreflight -->

Reconciliation writes selected managed content, conditionally deletes exact inactive paths, applies ordinary cleanup rules, writes and reads back canonical protected policy when required, then records the applied release, projection, and policy identity. Local rclone filters prevent expected writes; the Worker interceptor remains the authority when traffic reaches R2. Operator rollout, destructive-mode acceptance, and recovery belong to the private [Managed Environment runbook](https://github.com/nikolanovoselec/codeflare-private/blob/main/docs/operations/managed-environment.md). <!-- @impl: src/lib/r2-seed.ts::buildReconcileCleanupPreflight --> <!-- @impl: src/lib/r2-seed.ts::deleteExactInactiveConfigs --> <!-- @impl: src/lib/r2-seed.ts::deleteRetiredManagedConfigs --> <!-- @impl: src/lib/managed-r2-policy.ts::buildManagedR2Policy --> <!-- @impl: entrypoint.sh::prepare_managed_resource_filter -->

### Why rclone bisync (Not s3fs)

s3fs FUSE: every file op = network call (~340ms PUT, ~50ms HEAD), fragile on network hiccups, "Socket not connected" errors.

rclone bisync: all file ops on local disk (<1ms), background daemon every 15 minutes (two minutes after a failed cycle, SIGUSR2-interruptible for manual triggers from the storage panel), final bisync on shutdown via the DO-side synchronous drain (`POST /internal/final-sync`, 120s budget) before stop. See [AD56](../decisions/README.md#ad56-15-minute-bisync-cadence-with-manual-triggers) for the cadence rationale and [AD57](../decisions/README.md#ad57-135-second-shutdown-budget-for-final-bisync) for the shutdown budget.

## Synchronization Lifecycle

### Restricted Operator Persistence

Restricted operator sessions use the parent-owned scoped Sync now contract in [REQ-OPERATOR-023](../../sdd/spec/operators.md#req-operator-023-explicit-operator-synchronization) and [REQ-OPERATOR-024](../../sdd/spec/operators.md#req-operator-024-independent-synchronization-verification), not whole-home restore or bisync. Trusted startup fixes the activity, session, policy digest, local `~/Operators` root, owner bucket, `Operators/` storage prefix, private manifest prefix, and authority deadline. Candidate requests may name only a stable operation ID, request digest, and bounded file manifest; they cannot choose credentials, a bucket, another local root, or list/copy/delete authority. <!-- @impl: host/src/operator-sync-service.ts::createOperatorSyncService -->

For an accepted operation, authenticated `POST /internal/bisync-trigger` invokes scoped Sync now. The host persists a credential-free receipt before effects, opens only regular non-symlink declared files beneath `~/Operators`, and verifies every declared size and SHA-256. It mirrors at most 128 files and 8 MiB under `Operators/` without implicit deletion. Only after all declared objects succeed does it write the bounded manifest under private `.codeflare/operators/<activity>/<operation>/` metadata; that manifest binds activity, session, operation, request and policy digests plus the exact file list. <!-- @impl: host/src/operator-sync.ts::OperatorSyncService --> <!-- @impl: host/src/operator-sync-io.ts::OwnedOperatorSyncFiles -->

The activity-owned durable seal is separate from the host receipt: the parent prepares the operation scope before host effects, authorizes writes only while prepared, seals the private manifest prefix after upload, and accepts independent verification only for that sealed manifest digest and the declared `Operators/` files. A changed repeat conflicts. A lost or nonterminal response becomes `unknown` and is never automatically replayed. Shutdown may wait for an already uploading receipt but does not initiate persistence; restricted final sync remains denied. Ordinary human Sync now is unchanged. <!-- @impl: src/operators/activity.ts::OperatorActivity --> <!-- @impl: entrypoint.sh::drain_operator_sync_shutdown -->

This host upload plus independent R2 readback provides implemented persistence mechanics, not deployed acceptance. Live owner isolation, real R2 evidence, expiry, restart, and incomplete-upload behavior remain separate deployment acceptance gaps; the retired Gate 1 fixture cannot be used to perform those checks. The private endpoint envelopes are registered in [Internal Operator Host APIs](api-reference.md#internal-operator-host-apis).

### Initial Sync on Startup

[REQ-STOR-004](../../sdd/spec/storage.md#req-stor-004-initial-sync-restores-files-on-container-start) and [REQ-STOR-031](../../sdd/spec/storage.md#req-stor-031-managed-resource-container-sync) govern this startup order. <!-- @impl: entrypoint.sh::complete_managed_curation_startup --> <!-- @impl: entrypoint.sh::relay_managed_pi_extensions -->

1. Startup validates the canonical agent selection and prepares Enterprise CA trust when applicable. Governed Mode without active verified curation stages only the selected baked roots before one-way R2 restore; verified curation skips the baked lay-down. <!-- @impl: entrypoint.sh::validate_coding_agent_selection --> <!-- @impl: entrypoint.sh::lay_down_agent_seed_preseed -->
   A required restore must complete successfully. If it fails or times out, the workspace does not start and no outbound baseline or final sync runs. <!-- @impl: entrypoint.sh::run_initial_r2_restore -->

2. Managed configuration and tab autostart finish. Pi relay runs only when Pi is active, and Claude context-mode setup runs only when Claude Code is active. <!-- @impl: entrypoint.sh::complete_managed_curation_startup --> <!-- @impl: entrypoint.sh::relay_managed_pi_extensions -->

    Baked mode restores image bytes and removes retired managed files; remote curation preserves release-owned bytes while restoring the image-owned context-mode runtime they import. <!-- @impl: entrypoint.sh::relay_managed_pi_extensions -->
3. `rclone bisync --resync --ignore-checksum --max-delete 100 --check-sync=false --retries 3 --retries-sleep 10s` to establish baseline (non-blocking - runs in background), then start the 15-minute daemon (SIGUSR1 for ordinary requests, SIGURG for final sync, SIGUSR2 for explicit cloud Sync now)

The generated writes in step 2 settle before the baseline so they do not create immediate post-baseline hash/mtime mismatches. Startup and successful bisync also attempt to restore `.mjs` and `.sh` hook executable bits under the hooks root, without following symlinks. R2 does not preserve these bits; repair is best effort and does not serialize a concurrent hook launch. [REQ-STOR-002](../../sdd/spec/storage.md#req-stor-002-file-persistence-across-sessions) <!-- @impl: entrypoint.sh::repair_hook_exec_bits -->

Settings assembly recreates its parent directory if restore left it absent, then preserves the normal existing-settings merge ([REQ-AGENT-099](../../sdd/spec/agents.md#req-agent-099-agent-settings-and-plugins-assembled-at-container-start)). Fatal startup still runs shutdown cleanup without converting its nonzero exit status into success; graceful signals retain their ordinary successful exit ([REQ-OPS-010](../../sdd/spec/operations.md#req-ops-010-graceful-container-shutdown-preserves-data)). <!-- @impl: entrypoint.sh::SETTINGS_FILE --> <!-- @impl: entrypoint.sh::shutdown_once -->

### Session capture compaction (REQ-STOR-052)

The existing bisync lifecycle runs daily UTC compaction after workspace readiness and a successful natural sync. Normal sync does not wait for readiness. No agent, enable flag, or second scheduler controls compaction. `scripts/compact-session-captures.mjs` prepares deterministic `Vault/Raw/Sessions/Archive.md` and records cold captures in a local manifest. Recognized filename timestamps must be strictly older than 48 hours at preparation. The manifest freezes that instant for deletion. <!-- @impl: entrypoint.sh::run_vault_session_compaction_after_sync --> <!-- @impl: entrypoint.sh::run_daily_vault_session_compaction --> <!-- @impl: scripts/compact-session-captures.mjs::main -->

The compactor deletes only recorded sources whose contents still match its manifest. One final bisync transfers the archive and source deletions together. Archiving never probes or updates graphs, moves provenance or queues graph work. A failed step leaves the UTC day unstamped for retry. If the archive transfer succeeds, incomplete Hermes persistence does not prevent the completion stamp ([AD153](../decisions/README.md#ad153-session-capture-compaction-preserves-durable-memory)).

All bisync commands use `--ignore-checksum` to skip post-transfer MD5 verification. rclone treats hash mismatches as fatal ("corrupted on transfer"), which aborts bisync when files change during transfer (e.g., coding agents modifying workspace files). Change detection still uses modtime + size; files that change mid-transfer are caught in the next 15-minute cycle (or sooner via a manual Sync-now trigger).

Initial restore uses the deployment’s validated `RESSOURCE_TIER`, passed through the Worker rather than inferred from visible host CPUs. Default and `saas` (1 vCPU) use 48 transfers; `high` (2 vCPU) uses 96. `low` and missing or unrecognized profiles retain 32. Restore keeps 32 checkers, including on replay. Baseline and steady-state bisync remain at 32 transfers and 64 checkers. [REQ-STOR-004](../../sdd/spec/storage.md#req-stor-004-initial-sync-restores-files-on-container-start) <!-- @impl: src/container/container-env.ts::buildEnvVars --> <!-- @impl: entrypoint.sh::initial_sync_from_r2 -->

Whole-home restore and bisync (baseline and daemon) use `--min-size 1B` to skip zero-byte files, avoiding rclone failures when an R2 SSE-C `HeadObject` request for an empty object returns HTTP 400. <!-- @impl: entrypoint.sh::initial_sync_from_r2 --> <!-- @impl: entrypoint.sh::establish_bisync_baseline --> <!-- @impl: entrypoint.sh::bisync_with_r2 -->

The [scoped Hermes transfer](#rclone-sync-modes-req-stor-003) preserves zero-byte Markdown: skipping it would leave old memory in R2 after a user clears a file. For the exact session Markdown and fixed master paths, eligible SSE-C HEAD and GET failures can retry without the key. Strict egress forwards the marked retry only for authorized Hermes paths in the bound bucket and returns the result only if R2 verifies it is empty. See [REQ-MEM-041 AC2](../../sdd/spec/memory.md#req-mem-041-session-isolated-hermes-markdown) and [REQ-MEM-044](../../sdd/spec/memory.md#req-mem-044-consolidate-hermes-on-graceful-shutdown). <!-- @impl: entrypoint.sh::transfer_pi_hermes_memory --> <!-- @impl: entrypoint.sh::restore_pi_hermes_masters --> <!-- @impl: scripts/patch-rclone-bisync.py::patch --> <!-- @impl: src/egress-controller.ts::EgressController -->

`--max-delete 100` is a **percentage**, not an absolute file cap: admitted deletions can propagate even when they remove all prior files. This preserves the effective old behavior, not a new relaxation: [rclone v1.75.2 `Options.applyContext`](https://github.com/rclone/rclone/blob/v1.75.2/cmd/bisync/cmd.go#L205-L219) clamped the former `5000` argument to 100% and reset the operations-level limit to `-1`; it never imposed a 5,000-file cap. [v1.76.0](https://github.com/rclone/rclone/blob/v1.76.0/cmd/bisync/cmd.go#L207-L223) rejects values above 100 instead. Both versions abort only when the deletion ratio exceeds the configured percentage. The explicit 100% policy allows compaction and bulk workspace deletions without `--force`; filters, scope restrictions, and recovery vetoes remain unchanged. The default 50% would abort even a single folder deletion in a small config-heavy sync.

### What's Synced vs Excluded (REQ-STOR-011)

Home-policy admission and scope transitions follow [REQ-STOR-055](../../sdd/spec/storage.md#req-stor-055-home-persistence-admission-and-scope-transitions); the Administration choice follows [REQ-SETUP-028](../../sdd/spec/setup.md#req-setup-028-administration-persistence-policy-selection), and its guidance follows [REQ-SETUP-234](../../sdd/spec/setup.md#req-setup-234-persistence-policy-selector-guidance). Workspace scope remains governed by REQ-STOR-011.

**Administration → Data governance → Save only approved locations** lets authorized administrators in Default, Onboarding, SaaS, and Enterprise choose the deployment-wide policy for how file locations become eligible for sync. Outside Enterprise this area exposes only sync policy; Enterprise retains its aggregate encryption/download controls. Non-Enterprise preview and direct Apply reject those Enterprise-only fields rather than changing their stored values. Sync copies eligible files to R2, the persistent storage bucket used to restore them when a session container is recreated.

- **Off: Exclude mode (default).** Files in locations covered by sync are saved unless explicitly excluded. This supports new tools without enrolling each new location, but temporary downloads and caches can accidentally end up in R2 when placed within sync scope.
- **On: Include mode.** Only approved persistent namespaces are saved. Files elsewhere are not saved and cannot be restored after container recreation. Established agent homes are recursive, so new nested configuration and state files remain eligible; reviewed transient restrictions still apply.

Both policies limit agent homes to the deployment’s validated `CODEFLARE_CODING_AGENTS` selection, not the foreground agent. An omitted selection enables all six. Restore, baseline and subsequent bisync exclude disabled agents’ home directories, including `.gemini/` for Antigravity, Claude’s `.claude.json`, `.claude.json.*` and `.claude_unleashed_consent`, and OpenCode’s `.local/share/opencode/`. Disabling an agent does not purge ordinary remote files; re-enabling it makes them eligible again. Workspace metadata, shared application data and Advisor settings remain independent. <!-- @impl: entrypoint.sh::validate_coding_agent_selection --> <!-- @impl: entrypoint.sh::compose_rclone_filters -->

Both policies use the same workspace/session gates, managed-resource protection and reviewed cache/runtime exclusions. Neither policy can identify every future cache by intent. Omitted policy preserves the saved selection; only absent storage defaults to Exclude, while malformed stored policy fails closed. Preview is read-only, and Apply retains revision, active-run, and Setup guards. Policy changes apply to all users' new or restarted sessions, not to an already running daemon; saving does not automatically restart sessions or delete existing files from either side.

The existing **Sync Workspace Folder** switch still selects `full` or `none` on the next session restart. Full preserves ordinary workspace content, including hidden, binary, extensionless, ignored/untracked files and Git history, subject to the existing transient exclusions. Metadata remains a direct-configuration mode, not a new UI choice. Changing scope does not delete excluded local or remote data; the existing newest-side-wins baseline establishes the new scope before ordinary deletion propagation resumes.

| Path | Synced | Reason |
|------|--------|--------|
| `~/.claude/`, `~/.codex/`, `~/.copilot/`, `~/.gemini/`, `~/.pi/` | Selected agents only, subject to transient and managed-policy vetoes | Forward-compatible agent configuration, authentication, personal resources and durable state; Pi's base-level workflow configuration and recovery archives persist too, not only `agent/`. New nested names do not require a new allowlist entry. Main-history retention and the exclusions below remain separate contracts. |
| `~/.impeccable/` | Yes, subject to transient rules | Shared design resources. |
| `~/.pi/agent/npm/package.json`, `package-lock.json`, and custom local package source | Yes | User dependency declarations and source are durable inputs; `node_modules` is a reconstructible installation, not a reason to exclude the whole npm root. |
| `~/.pi/agent/mcp.json.migrated*` | Yes | Existing lossless recovery archives may contain original custom configuration; preservation does not run another migration. |
| `~/.vscode-oss-shared/` | Yes | Shared application state can contain unique trust and secret-storage data; recreating an empty database does not restore it. |
| `~/.local/share/**`, `~/.local/bin/**` | Yes, subject to the explicit exclusions below | Existing user application data and executable namespaces remain forward-compatible; known installer/download stores, logs, telemetry counters and regenerated binaries are not admitted merely because they sit here. |
| `~/Getting Started.md`, `~/Documentation/**`, `~/Examples/**` | Yes | Product guidance and examples remain available after recreation. |
| `~/Uploads/**`, `~/Temporary/**`, `~/Operators/**` | Yes, subject to existing ownership and transient rules | Ordinary user files retain their formats and future filenames; disposable agent checkouts and known generated state are not durable user content. Restricted Operator uploads retain their separate scoped manifest authority. |
| `/run/codeflare/openvscode/sidebar/**` | **NO** | Browser IDE container-lifetime runtime and Claude configuration state. This path is outside the synced home tree and is removed with the container. |
| `/run/codeflare/openvscode/data/**` | **NO** | Live session-isolated editor databases, user extension package directories, workspace/global extension state, SecretStorage, authentication, chat history, logs, WAL, and SHM stay temporary and outside sync. |
| `~/.codeflare/ide-ui-state.json` | Yes | Bounded Browser IDE continuity for theme, keyboard layout, Explorer, and open files ([REQ-IDE-002](../../sdd/spec/browser-ide.md#req-ide-002-session-isolated-ide-not-bucket-stable), [REQ-IDE-016](../../sdd/spec/browser-ide.md#req-ide-016-bounded-ide-state-capture-and-restore-ordering), [REQ-IDE-057](../../sdd/spec/browser-ide.md#req-ide-057-browser-ide-state-capture-at-editor-exit)). <!-- @impl: scripts/browser-ide-ui-state.py::capture --> |
| `~/.codeflare/ide-extensions.json` | Yes | Maximum-64-KiB Browser IDE intent manifest containing at most 50 extension identities plus bounded contributed global settings; no VSIX or extracted package bytes ([REQ-IDE-036](../../sdd/spec/browser-ide.md#req-ide-036-persistent-user-managed-extensions)). <!-- @impl: openvscode/agent-sidebar/src/extension-persistence.ts::captureExtensionManifest --> <!-- @impl: scripts/browser-ide-extensions.py::capture --> |
| `~/.codeflare/herdr/sessions/*/session.json` | Yes | Herdr snapshots restore topology, cwd, focus, and native agent references. Restored Pi waits for lifecycle authority, with metadata fallback when signaling is unavailable. Pane history, sockets, logs, and process state remain excluded ([REQ-TERM-033](../../sdd/spec/terminal.md#req-term-033-durable-herdr-structural-session-recovery)). <!-- @impl: image/herdr/codeflare-herdr-terminal::prepare_runtime --> <!-- @impl: image/herdr/codeflare-herdr-terminal::wait_for_restored_agent --> <!-- @impl: entrypoint.sh::RCLONE_FILTERS_COMMON --> |
| `~/.codeflare/review-state/v1/**` | Yes | Immutable exact-head review completion markers follow the user across clones, worktrees, sessions, replacement containers, and devices sharing the bucket. Ten markers per repository and branch remain for 30 days ([REQ-STOR-027](../../sdd/spec/storage.md#req-stor-027-review-completion-marker-sync)). <!-- @impl: entrypoint.sh::RCLONE_FILTERS_COMMON --> |
| `~/.gitconfig`, `~/.bash_history`, `~/.profile`, `~/.zshrc`, `~/.claude.json` and existing manual configuration backups | Claude files only when Claude Code is enabled | Explicit personal configuration and continuity; generated Bash startup files remain excluded. |
| `~/workspace/` | Depends on `SYNC_MODE` | Excluded by default (`none`). Synced when `full` or partially with `metadata`. |
| `~/.npm/`, `~/.bun/` | **NO** | Package manager caches, regenerated |
| `~/.cache/**` | **NO** | Not restored from or uploaded to R2, even when nested names match a sync inclusion rule. Use designated persistent folders such as `~/Uploads/` or `~/Temporary/` for files you want to keep, subject to their existing exclusions. |
| `~/.config/opencode/**` | When OpenCode is enabled, subject to managed and transient rules | OpenCode is an established agent resource home; managed exact paths or Exclusive roots still override ordinary admission. |
| `~/.config/rpiv-advisor/advisor.json` | Yes in Include and Exclude | Preserves the default-path Advisor model and reasoning effort across container restores. Other RPIV files and custom `XDG_CONFIG_HOME` locations do not gain sync eligibility from this rule. [REQ-STOR-263](../../sdd/spec/storage.md#req-stor-263-advisor-settings-persistence). |
| `~/.wrangler/`, other `~/.config/**` | **NO** unless explicitly admitted | Preserve the existing restricted configuration scope, including exclusion of R2 transport credentials; do not infer that every possible user configuration is reconstructible. |
| `~/.local/share/claude/**` | **NO** | Native installer version binaries (leftover data, removed from build) |
| `~/.local/share/chrome-devtools-mcp/telemetry_state.json` | **NO** | Recreated stock telemetry timestamps, not MCP configuration or browser/task state; neighboring tool data is not blanket-excluded. |
| `~/.impeccable/update-check.json`, `staleness-check.json` | **NO** | Regenerated update/notification-check caches; tool configuration remains eligible. |
| `~/.local/share/uv/**`, `~/.local/bin/uv`, `~/.local/bin/uvx` | **NO** | uv tool venvs and binaries (graphifyy venv ~275MB lives at `/root/.local/share/uv` baked into the image; the user-side mirror is duplicate cruft, regenerable). |
| `~/.context-mode/**` | **NO** | v2 shared per-project SQLite index and session cache; regenerated locally, never restored as live SQLite state. |
| `~/.claude/context-mode/**` | **NO** | context-mode plugin FTS5 store and per-session SQLite DBs (~255MB on an active session, pure cache, regenerable by re-indexing). |
| `~/.copilot/logs/**`, `~/.copilot/pkg/**`, `~/.copilot/*.db-{wal,shm}` | **NO** | Copilot logs, auto-update binary, and ephemeral SQLite companions |
| `~/.codex/sessions/**`, `~/.codex/plugins/cache/**`, `~/.codex/cache/**`, `~/.codex/logs*.sqlite*`, `~/.codex/log/**`, `~/.codex/tmp/**`, etc. | **NO** | Codex session data, regenerated plugin/app caches, and log databases |
| `~/.codex/skills/.system/**` | **NO** | Codex's bundled system skills (imagegen, skill-installer) ship inside the codex binary and are re-extracted on launch (`.codex-system-skills.marker` gate). Not codeflare-managed, not user content - same locally-regenerated rationale as `.agents/`. |
| `~/.claude/cache/**`, `~/.claude/debug/**`, `~/.claude/file-history/**`, etc. | **NO** | Claude Code session-specific ephemeral data |
| `~/.claude/projects/**/*.jsonl` | Yes (partial) | Up to ten candidate JSONL files sync for resume under [REQ-STOR-012](../../sdd/spec/storage.md#req-stor-012-main-session-transcript-cleanup); nested `subagents/`, `tool-results/`, and `workflows/` remain excluded. <!-- @impl: transcript-retention.mjs::discoverTranscripts --> |
| `~/.claude/projects/**/subagents/**`, `tool-results/**`, `workflows/**` | **NO** | Native subagent transcripts, tool artifacts, and per-session workflow state are not required to resume the main session. <!-- @impl: entrypoint.sh::RCLONE_FILTERS_COMMON --> |
| `~/.claude/usage-data/**`, `~/.claude/backups/**`, `~/.claude/tasks/**` | **NO** | Insights reports, settings backups, task state (all regenerated) |
| `~/.claude/sessions/**`, `~/.claude/history.jsonl` | **NO** | Session metadata, command history (ephemeral) |
| `~/Temporary/.agent-work/**`, `~/Temporary/codeflare-sdk-audit/**`, `~/Temporary/codeflare-sdk-audit-lock-prep/**`, `~/Temporary/codeflare-questionnaire-timeout/**`, `~/Temporary/native-promise-proof-20261025/**`, `~/Temporary/operator-native-release-20261025/**`, `~/Temporary/dispatcher-v0.1.32-4034621/**` | **NO** | Disposable agent checkouts and downloaded SDK/release artifacts. These exclusions precede the positive Temporary tray rule in every sync mode. Use `/tmp` for future disposable downloads and worktrees; ordinary Temporary files and recovery notes still persist. Existing R2 objects require explicitly authorized cleanup; exclusions alone do not purge them. |
| `~/.pi/agent/settings.json` | **YES** | Both policies upload and restore user settings. Entrypoint reapplies Smart Compact after restore. Any old `settings.sync.json` projection is ignored. [REQ-AGENT-223](../../sdd/spec/agents.md#req-agent-223-pi-smart-compact-settings-preservation) |
| `~/.pi/agent/work-evidence/**` | **NO** | Ad-hoc investigation artifacts remain local; the common root-anchored filter excludes them from restore and every bisync mode without excluding adjacent agent configuration or nested user tray content. Existing copies require explicit cleanup; exclusion alone does not delete them. |
| `~/.codeflare/classic/sessions/cf-<sessionId>/{agent-session-id,pi-chat-history.json}` | Yes (current Classic session only) | Stores the exact selected transcript ID and the session’s Chat history membership, not transcript contents. [REQ-STOR-004](../../sdd/spec/storage.md#req-stor-004-initial-sync-restores-files-on-container-start). |
| `~/.pi/agent/sessions/**/*.jsonl` | Yes (partial) | Up to fifteen candidate JSONL files sync for `--resume` under [REQ-STOR-012](../../sdd/spec/storage.md#req-stor-012-main-session-transcript-cleanup). Task subdirs (`**/tasks/**`), disposable `.conflict*` copies, and the context-mode FTS5 store (`~/.pi/context-mode/**`) remain excluded. `~/.pi/agent/npm/node_modules/` is an image-seeded cache; see [container.md](container.md#pi-extension-npm-cache). <!-- @impl: transcript-retention.mjs::discoverTranscripts --> <!-- @impl: entrypoint.sh::RCLONE_FILTERS_COMMON --> |
| `~/.cpan/**` | **NO** | Perl CPAN package manager cache, regenerated |
| `~/.gemini/tmp/**` and documented Antigravity runtime/download paths | **NO** | Antigravity uses the `.gemini` home; authentication and personal resources persist, while known temporary stores do not. |
| `~/.local/share/opencode/log/**`, `opencode.db-shm`, `opencode.db-wal` | **NO** | OpenCode session logs and SQLite temp files |
| `.claude/mcp-*.json` | **NO** | MCP auth cache; created and deleted within milliseconds, listing-then-missing causes bisync fatal errors. Regenerated on every connect. |
| `~/.graphify/**` | **NO** | Legacy machine-local state is neither restored nor used as a query source. |
| `**/graphify-out/**` ([REQ-AGENT-023](../../sdd/spec/agents.md#req-agent-023-knowledge-graph-capability-graphify)) | **NO** | Repository graphs are built or refreshed only on explicit user request. Commit `graphify-out/graph.json` to the repository itself so clones receive it. Uncommitted output is local and ephemeral. The Vault exceptions below take precedence. |
| `Vault/graphify-out/vault-graph.json`, `Vault/graphify-out/vault-extract-manifest.json`, `Vault/graphify-out/vault-extract-initialized` (advanced mode) | Yes | Cumulative graph source, committed extraction high-water mark and initialization record persist despite the derived-graph exclusion. |
| `Vault/Raw/Sessions/Archive.md` (advanced mode) | Yes | Deterministic image-owned cold-capture archive; ordinary Vault inclusion persists it, while semantic extraction includes individual Markdown captures but excludes the archive. |
| `Vault/graphify-out/vault-extract-manifest.*.pending.json`, `.graphify_chunk_*.json` | **NO** | Pi request-specific staging/chunks are ephemeral; only hash-validated success promotes the canonical manifest. |
| `Vault/graphify-out/graph.html` | **NO** | Derived visualization; an existing copy can sync separately under `Vault/Raw/Graphs/vault-graph.html`. |

The home-cache rule `- /.cache/**` takes precedence over inclusion rules even in flat S3 listings, where nested names such as `.codeflare` could otherwise match. Initial restore, baseline and periodic bisync exclude the home cache in every mode. The transfer exclusion does not delete existing files or authorize deletion. Separate post-transfer conflict-copy cleanup still applies to matching basenames, including inside the home cache. The separate nested-cache rule `- .cache/**` is unchanged. See [REQ-STOR-011 AC4](../../sdd/spec/storage.md#req-stor-011-sync-mode-controls-workspace-scope) and [REQ-STOR-258](../../sdd/spec/storage.md#req-stor-258-home-cache-exclusion). <!-- @impl: entrypoint.sh::RCLONE_FILTERS_COMMON -->

Preserving an existing HOME-based shared IDE database is not a change to Browser IDE's session-isolated `/run/codeflare/openvscode/data/**` boundary. That runtime remains ephemeral; eligibility for home sync also does not establish a consistent snapshot of a live SQLite database.

Both Browser IDE manifests are atomic mode-`0600` regular files. The 1 MiB UI snapshot contains only allowlisted theme values, string-valued `keyboard.layout`, and key-specific canonical Explorer/open-file resources captured after code-server is reaped. The separate 64 KiB extension manifest contains lowercase IDs, exact versions, optional audit metadata, a warning acknowledgement, and bounded contributed global settings. <!-- @impl: scripts/browser-ide-ui-state.py::capture --> <!-- @impl: openvscode/agent-sidebar/src/extension-persistence.ts::captureExtensionManifest --> <!-- @impl: scripts/browser-ide-extensions.py::capture -->

Managed/UI-continuity keys are excluded; failed gallery restores remain as intent, and only `.obsolete` proves uninstall. First-match filters admit those bounded manifests, the current session's structural Herdr `session.json` and exact Classic/Herdr Pi binding, the managed extension manifest, and `review-state/v1/**`; other `~/.codeflare/**` paths stay excluded. Native Pi transcript retention remains unchanged. Chat's runtime tickets and discovery link are not home-sync data. Changed extension intent signals the existing bisync daemon; review completion follows periodic cadence or final drain without forcing another run. <!-- @impl: preseed/agents/pi/extensions/review-completion-state.ts::writeCompletion --> Sync-now, coalescing, and newest-wins convergence remain unchanged. <!-- @impl: entrypoint.sh::_openvscode_supervise_loop --> <!-- @impl: entrypoint.sh::RCLONE_FILTERS_COMMON -->

Only semantic extraction of new or changed Vault files writes `vault-graph.json`, under a bounded writer lock ([REQ-MEM-009](../../sdd/spec/memory.md#req-mem-009-vault-graph-accumulates-monotonically-across-extractions)). The restored manifest prevents unnecessary reprocessing. Readiness does not probe or publish a graph. [Explicit queries](vault.md#graph-publication-and-merge-req-vault-004) read the Vault and current checkout together when both exist, otherwise the available source. The private join lasts only for the request; there is no third graph to sync.

The three canonical `VAULT_FILTER` exceptions precede the derived-graph exclusion and ordinary Vault admission because rclone uses first-match semantics. `- Vault/graphify-out/**` drops derived output: `graph.json`, `graph.html`, chunks, `.graphify_labels.json`, `GRAPH_REPORT.md`, cache, and Graphify's own manifest. An HTML file under `Vault/Raw/Graphs/` is not a graph source.

### rclone Sync Modes (REQ-STOR-003)

These workspace scopes are independent of the deployment-wide Include/Exclude persistence policy. Exclude mode does not turn workspace sync on, and Include mode does not narrow an enabled workspace to Git-tracked or text files.

| Mode | Workspace Sync | Use Case |
|------|---------------|----------|
| `none` | Excluded entirely | Default. Settings and config only. |
| `full` | Entire `workspace/` subject to common exclusions | Persistent storage across stop/resume |
| `metadata` | Only agent config files (`.claude/` and `CLAUDE.md`) per repo | Lightweight project context sync |

All modes always exclude these groups:

- Shell/runtime caches: `.bashrc`, `.bash_profile`, `.npm/**`, `.bun/**`, `.cache/**`, `.wrangler/**`, `.config/**`, `.local/state/**`, `.local/share/code-server/coder-logs/**`, `.local/share/Trash/**`, `.cpan/**`.
- Python artifacts: contents of `.venv/`, `.venv-*/` and `__pycache__/` directories at any depth, plus `*.pyc` and `*.pyo` files. These exclusions precede positive agent, Vault and tray rules.
- Dependency trees: Include and Exclude skip directories named `node_modules` or ending in `node_modules` at any depth, such as `installer-node_modules`. This does not exclude ordinary files by suffix or dependency manifests outside those trees. <!-- @impl: entrypoint.sh::RCLONE_FILTERS_COMMON -->
- Graph and context caches: `**/graphify-out/**`, `.graphify/**`, `.claude/context-mode/**`, `.pi/context-mode/**`, `.gemini/context-mode/**`.
- Local tool stores: `.local/share/claude/**`, `.local/share/uv/**`, `.local/bin/uv`, `.local/bin/uvx`, `.claude/mcp-*.json`.
- Copilot/OpenCode/Gemini state: `.copilot/logs/**`, `.copilot/pkg/**`, `.copilot/session-state/**`, `.copilot/*.db-wal`, `.copilot/*.db-shm`, `.gemini/tmp/**`, `.local/share/opencode/log/**`, `.local/share/opencode/opencode.db-shm`, `.local/share/opencode/opencode.db-wal`.
- Codex volatile state: `.codex/sessions/**`, `.codex/plugins/cache/**`, `.codex/cache/**`, `.codex/logs*.sqlite*`, `.codex/*.sqlite-shm`, `.codex/*.sqlite-wal`, `.codex/.tmp/**`, `.codex/log/**`, `.codex/models_cache.json`, `.codex/.personality_migration`, `.codex/shell_snapshots/**`, `.codex/tmp/**`, `.codex/version.json`, `.codex/skills/.system/**`.
- Claude volatile state: `.claude/cache/**`, `.claude/debug/**`, `.claude/file-history/**`, `.claude/plugins/marketplaces/**`, `.claude/projects/**/subagents/**`, `.claude/projects/**/tool-results/**`, `.claude/projects/**/workflows/**`, `.claude/session-env/**`.
- More Claude volatile state: `.claude/shell-snapshots/**`, `.claude/stats-cache.json`, `.claude.json.backup.*`, `.claude/usage-data/**`, `.claude/backups/**`, `.claude/tasks/**`, `.claude/sessions/**`, `.claude/history.jsonl`, `.claude/daemon/**`, `.claude/daemon.*`, `.claude/daemon-auth-*`, `.claude/gh-pr-status-cache.json`, `.claude/paste-cache/**`, `.claude/jobs/**`, `.claude/*.bak.*`, `.claude/settings.json.bak*`, `.claude/skills.bak.*/**`.
- Retired managed distributions: the local `pi-smart-compact-10.6.2`, `pi-codex-fast-0.1.13` and `pi-codex-fast-0.1.16` directories under `.pi/agent/packages/`, and the exact obsolete Impeccable JavaScript distribution files under the Pi and Claude skill roots.
- Pi generated backups: pre-trim `.jsonl.pre-trim-*.gz` copies under the session tree, `compact-backups/`, `memory-trial-backup/`, Smart Compact dedup settings backups, and timestamped MCP preseed snapshots under `.pi/recovery/`.
- Retired recovery snapshots: `.pi/recovery/preseed-49b41e8-q83beate/` and `.pi/recovery/trimmer-activation-xn3wb8bw/`.
- Pi task transcripts: `.pi/agent/sessions/**/tasks/**`.
- Pi transcript conflict copies: `.pi/agent/sessions/**.conflict*`.

Include and Exclude preserve eligible live transcripts, unrelated configuration backups, other packages, active native launchers and custom scripts. The exclusions do not delete previously stored objects.

In advanced mode the `VAULT_FILTER` re-includes `Vault/graphify-out/vault-graph.json`, `Vault/graphify-out/vault-extract-manifest.json` and `Vault/graphify-out/vault-extract-initialized` ahead of `+ Vault/**`; `- Vault/graphify-out/**` excludes derived HTML, request-specific pending manifests/chunks, and other generated output. Pi promotes staged bytes to the canonical manifest only after exact native success, so a crash or R2 sync cannot persist uncommitted high-water state. Edits made during an active extraction remain outside the promoted manifest and become eligible at the next resumed-session or 20-prompt hash check ([REQ-VAULT-026](../../sdd/spec/vault.md#req-vault-026-vault-extract-change-detection-survives-container-restart-content-hash-manifest), [REQ-VAULT-027](../../sdd/spec/vault.md#req-vault-027-pi-vault-extraction-delivery-is-visible-and-transactional)).

Whole-home sync excludes `Vault/Memory/Sessions/` and `.pi/agent/hermes-memory-config.json` in both Include and Exclude policies. The generated config is not downloaded or uploaded, and an older R2 copy is not purged ([REQ-MEM-035 AC2](../../sdd/spec/memory.md#req-mem-035-durable-pi-facts-with-disposable-local-search)). In the direct layout, the scoped Advanced Pi transfer handles the admitted session’s Markdown and layout marker, including empty Markdown, plus its optional consolidation seed baseline. The whole-home minimum-size rule is unchanged. Databases, sidecars, journals, locks and recovery artifacts never transfer through that scope. [Hermes persistence and retention](vault.md#durable-pi-facts) explains direct-store ownership and adapter admission. <!-- @impl: entrypoint.sh::transfer_pi_hermes_memory -->

Resume with a saved Hermes consolidation baseline uses one scoped inventory before copying. An incomplete copy does not make Hermes ready ([REQ-MEM-044](../../sdd/spec/memory.md#req-mem-044-consolidate-hermes-on-graceful-shutdown)). <!-- @impl: entrypoint.sh::transfer_pi_hermes_memory -->

Python exclusions are name-based: reserve `.venv` and `.venv-*` directories for disposable environments, and keep source and dependency manifests beside them. Regular files named `.venv` or `.venv-ytdlp` are not excluded by the directory-content rules; neither are arbitrary `venv/` or `site-packages/` source directories. Existing excluded R2 objects are not purged by this change. Their removal requires separately authorized cleanup; sessions on an older image still use their previous filters ([REQ-STOR-053](../../sdd/spec/storage.md#req-stor-053-regenerable-python-artifacts-stay-outside-home-sync)). <!-- @impl: entrypoint.sh::RCLONE_FILTERS_COMMON -->

Ordinary rclone operations consume one composed `--filter-from` policy: deterministic first-match precedence: verified managed vetoes first, applicable recovery vetoes next, then common transient exclusions and mode-specific positive rules, followed by Include's deny or Exclude's admission fallback. Mixing `--filter` positives with a separate `--filter-from` protection file is not equivalent: rclone groups flag families rather than honoring their textual interleaving. [REQ-STOR-011 Constraints](../../sdd/spec/storage.md#req-stor-011-sync-mode-controls-workspace-scope) retains all exclusions and live-file/nondeletion guarantees.

Memory-capture counter files used to live at `~/.memory/counter/**` and required an explicit exclude. They now live at `/tmp/.memory-counter/`, which is not synced because Cloudflare Containers use ephemeral disk; see [REQ-MEM-002](../../sdd/spec/memory.md#req-mem-002-capture-triggers-every-20-user-messages-and-on-resume).

**Note:** The `metadata` mode is defined in `entrypoint.sh` but the Container DO currently only maps `workspaceSyncEnabled` to `full` or `none`. The `metadata` mode can be used by setting `SYNC_MODE` directly in the container environment (see [configuration.md](configuration.md#container-environment) for the env var reference).

**Why `none` is the default.** Workspace directories can be large (gigabytes for compiled projects). Bisyncing the full workspace on every session start adds significant latency and R2 egress cost for content that git already tracks. The recommended pattern for workspace persistence is `git push` before stopping a session and `git clone` on the next. Enable `full` mode only for files that are genuinely hard to reproduce from source: local build artifacts, large datasets, or binary assets not committed to git. See [AD56](../decisions/README.md#ad56-15-minute-bisync-cadence-with-manual-triggers) for the cost-vs-staleness rationale behind the 15-minute cadence.

<a id="manual-sync-triggers-req-stor-015"></a>
### Manual and Final Sync Triggers (REQ-STOR-015)

The periodic cadence is supplemented by one user-driven freshness trigger and one lifecycle-owned durability trigger:

1. **Sync-now button**

     (storage panel toolbar, cloud-download icon). Calls `POST /api/sessions/sync`, which reads the authenticated user's workload-owning sessions (`starting`, `running`, `unreachable`, `stopping`) from D1 and fans out per-session triggers with a concurrency cap of 8. Stopped sessions are excluded. Per-session failures are isolated. The response carries `{ sessions: [{ sessionId, status: 'triggered' | 'not-running' | 'failed', error? }], count }`; `count` is the number of result rows, not successful transfers. The UI's “Synced N sessions” counts accepted triggers, not completed syncs. A migrating bucket returns zero results without forwarding. Rate-limited to 6 requests per minute per user. While Storage is visible, the toolbar checks live sync status only for workload-owning sessions. A daemon-reported `timeout` is terminal; a timed-out health request is not. File preview pauses observation without clearing confirmed sync state. A terminal daemon result or loss of workload ownership releases the lock. Stopped sessions and historical samples do not block the button. See [REQ-STOR-015](../../sdd/spec/storage.md#req-stor-015-explicit-sync-trigger-from-ui).
2. **Final sync at shutdown**

     (durability, not user-driven). In ordinary teardown, before signalling stop, the Container DO's `destroy()` runs a synchronous drain (`drainFinalSync` → `POST /internal/final-sync`, which triggers the daemon via SIGURG) and blocks until that bisync reaches a terminal status, while the container is still fully alive. An existing on-disk disk-space marker returns failure immediately without starting another sync. An in-memory-only block still prevents transfers, but final drain may wait for its timeout.

      The live drain receives up to 120 seconds (`FINAL_SYNC_BUDGET_MS`), limited by the remaining shared teardown deadline; the host endpoint's own poll cap is held strictly ABOVE that (125s) so the DO's abort — not the host loop — is the authoritative ceiling. An inverted host cap (below the budget) was the bisync-on-delete data-loss root cause and is now guarded against. In ordinary teardown, the DO's 135-second shared cap starts before the live drain. Pre-signal work consumes that same budget; SIGTERM does not grant a fresh 120 seconds. The trap is a best-effort backstop within remaining time, and failed or exhausted drain can lose last writes. Final-byte acceptance still requires independent readback.

     The legacy SIGTERM-trap watchdog is no longer the durability mechanism — the platform killed the container within ~3s of stop, never honoring the grace. See [AD57](../decisions/README.md#ad57-135-second-shutdown-budget-for-final-bisync) and [REQ-STOR-005](../../sdd/spec/storage.md#req-stor-005-graceful-shutdown-performs-final-sync).

Queued Advanced Hermes consolidation uses a validated snapshot after its best-effort final save. Native teardown records that save outcome without dispatching another drain. If startup definitively disabled Hermes before opening its store, [ordinary teardown](container.md#teardown-orchestration) attempts the bounded final drain instead; no Hermes save is claimed. <!-- @impl: src/container/index.ts::stopOwnedSession --> <!-- @impl: src/container/container-lifecycle.ts::destroy -->

The [Hermes merge worker](../../sdd/spec/memory.md#req-mem-044-consolidate-hermes-on-graceful-shutdown) uses existing owner-scoped R2 access. An empty whole-entry delta skips model selection, inference, and master I/O. Otherwise, it reads the four fixed Markdown masters without modifying local files or R2 objects, even on a miss or readback. After validating all four candidates, it checks destination types and write and search access on each parent or deepest existing ancestor without writes. If a check fails, no master is changed. Otherwise it publishes only those four masters under `Vault/Memory` and reads them back. <!-- @impl: host/src/hermes-shutdown-merge.ts::runHermesShutdownMerge -->

Consolidation-enabled direct-layout sessions exclude the four files from ordinary bisync in both Include and Exclude mode. The objects update independently. A new session can read a mix of older and newer masters during an upload or after one fails. An incomplete upload cannot grant a merge receipt. Confirmed container exit lets the queue move on; it does not cancel a write already sent to R2, which can still land later. Other Vault and workspace files keep their existing rules. <!-- @impl: host/src/hermes-shutdown-merge.ts::runHermesShutdownMerge --> <!-- @impl: host/src/hermes-shutdown-merge.ts::createHermesMergeStorage -->

R2 uploads do not auto-fan-out to running containers. The user clicks Sync-now to propagate a freshly uploaded file immediately, or waits for the next 15-minute cycle. The upload-side fire-and-forget trigger was removed: bursting many files at once (e.g., 20-file drag-drop) otherwise enumerated KV and fan-out RPC per file, blowing Worker subrequest budget for a feature that the manual button + cadence already cover.

**Daemon-side mechanism.** The host's authenticated `/internal/bisync-trigger` endpoint sends SIGUSR2 for explicit cloud Sync now requests, authorizing disk-space recovery. Ordinary triggers use SIGUSR1 and final drain uses SIGURG; neither clears that block. All three traps toggle the existing coalescing flags: `BISYNC_REQUESTED=1` (interrupt the current `sleep 900`) or `BISYNC_RERUN_REQUESTED=1` (queue exactly one rerun after the current cycle, if a bisync is mid-flight). Signals during one cycle coalesce to one rerun. Final sync does not schedule optional object repair ([REQ-STOR-262 AC6](../../sdd/spec/storage.md#req-stor-262-isolated-unreadable-r2-objects)). See [REQ-STOR-015 AC5](../../sdd/spec/storage.md#req-stor-015-explicit-sync-trigger-from-ui) for coalescing.

**Fan-out concurrency.** The eight-request cap bounds overlap, not the total Worker subrequests in a large fan-out. The concurrency fixture checks peak overlap and completion of every result in its 20-session case, not the platform subrequest limit. R2 provides atomic per-object writes, and bisync resolves ordered conflicts with `--conflict-resolve newer`, but Codeflare does not serialize different running containers that edit the same path. Equal or racing mtimes can temporarily diverge or select one writer; later cadence or resync converges only where timestamps establish an order. Manual fan-out uses the same bounded concurrent mode as the periodic daemon and therefore shares, rather than eliminates, that race. Git remains the preferred source-code authority. See [AD56](../decisions/README.md#ad56-15-minute-bisync-cadence-with-manual-triggers).

**Hibernation note.** Triggers are best-effort. A SIGUSR1 sent while the container is sleeping never reaches the daemon (the daemon process is dead); the next container wake runs a forced baseline bisync per [REQ-STOR-004](../../sdd/spec/storage.md#req-stor-004-initial-sync-restores-files-on-container-start) AC4, which absorbs any pending trigger. The Sync-now button surfaces hibernated sessions as `'not-running'` in the per-session result so the user gets honest feedback rather than a hang.

<a id="session-transcript-cleanup"></a>
### Session Transcript Cleanup ([REQ-STOR-012](../../sdd/spec/storage.md#req-stor-012-main-session-transcript-cleanup))

Claude Code keeps at most ten candidate JSONL files; Pi keeps at most fifteen. Cleanup flattens nested project/session directories into one quota per agent and considers every regular `.jsonl` file below `~/.claude/projects/` or `~/.pi/agent/sessions/`. Claude `subagents/`, `tool-results/`, and `workflows/` remain excluded; Pi `tasks/` remains excluded. Cleanup deletes selected candidate JSONL files only and leaves every directory and excluded child artifact alone. Before pruning or removing Pi conflict copies, it skips a store whose path resolves through a symlink, including a symlink in an ancestor. This check does not guarantee protection against concurrent path replacement. <!-- @impl: transcript-retention.mjs::discoverTranscripts --> <!-- @impl: transcript-retention.mjs::retainLatest -->

All Pi transcripts, including the last selected one, follow the same quota. Chat history shows only eligible retained conversations. If an existing managed binding’s transcript is missing, Resume reports it as unavailable without opening another transcript or starting empty. For the separate standalone launch race after validation, see [Classic startup](container.md#startup-sequence). <!-- @impl: transcript-retention.mjs::retainLatest --> <!-- @impl: host/src/pi-web-runtime.ts::createPiWebRuntime -->

A valid UUID filename and native schema allow the adapter to rank a candidate by transcript activity. Claude validates its session identity and supported transcript schema; Pi validates its version-3 `session` header. Unsupported filenames or schemas remain deletion candidates but switch the whole agent to mtime fallback. The adapters scan bounded head and tail windows, so large transcripts are not loaded into memory. <!-- @impl: transcript-retention.mjs::parseClaudeTimestamp --> <!-- @impl: transcript-retention.mjs::parsePiTimestamp --> <!-- @impl: transcript-retention.mjs::readLatestTimestamp -->

Malformed interior or trailing records are harmless when the header and latest timestamp remain recoverable. If one main candidate has an unknown shape or no recoverable timestamp, the whole agent falls back to deterministic `(mtime_ns, path)` ordering for that pass. Mixing native and restored filesystem chronology would be worse than either policy, so it is deliberately forbidden. <!-- @impl: transcript-retention.mjs::parseClaudeTimestamp --> <!-- @impl: transcript-retention.mjs::parsePiTimestamp --> <!-- @impl: transcript-retention.mjs::readLatestTimestamp -->

The entrypoint attempts cleanup after initial R2 restore and before writing the flag that normally releases host PTY prewarm. After 130 seconds the host can prewarm without the init flag only if required restore and policy checks passed. This does not prove pruning finished.

Regular and final `bisync_with_r2()` run cleanup after passing disk-space and filter checks, before attempting the transfer. A blocked sync does not reach this cleanup. A cleanup process failure does not block startup or the transfer, but a failed transfer does not establish that local deletions reached R2. Existing R2 exclusions for Claude subagents and Pi tasks remain; Pi conflict copies are also excluded. Codex is unchanged too: its session recordings stay excluded and its SQLite-backed transcript state has no smart-retention adapter. <!-- @impl: entrypoint.sh::release_agent_pty_after_cleanup --> <!-- @impl: entrypoint.sh::cleanup_main_transcripts --> <!-- @impl: entrypoint.sh::bisync_with_r2 --> <!-- @impl: entrypoint.sh::RCLONE_FILTERS_COMMON -->

Under [REQ-STOR-051](../../sdd/spec/storage.md#req-stor-051-pi-transcript-conflict-cleanup), Pi cleanup deletes every `.conflict*` file beneath `~/.pi/agent/sessions/`, including task paths and divergent copies. Pi cannot resume these files, and unique turns in them are intentionally disposable. The conflict-file sweep does not select canonical transcript filenames; normal ten-transcript retention still applies. Regular bisync also purges matching remote objects and excludes them from future synchronization. <!-- @impl: transcript-retention.mjs::deletePiConflictFiles --> <!-- @impl: entrypoint.sh::cleanup_remote_pi_transcript_conflicts --> <!-- @impl: entrypoint.sh::RCLONE_FILTERS_COMMON -->

## Conflict Resolution

Multi-session Sync-now fan-out relies on newest-file-wins comparison under absolute modification time. The commutative/associative rationale applies to that per-file comparison, not to arbitrary concurrently changing workspaces, deletion history, or a universal parallel-versus-serial convergence guarantee. The fan-out retains bounded concurrency and per-session failure isolation ([REQ-STOR-015](../../sdd/spec/storage.md#req-stor-015-explicit-sync-trigger-from-ui)).

After each existing user-storage sync attempt, shared cleanup removes eligible files whose basenames contain the case-sensitive `.conflict` marker from the same local and R2 roots, including inside Hermes session folders. Protected `Operators/**` and `.codeflare/operators/**` subtrees are excluded on both sides. Nonmatching originals, directories, symlinks and unrelated prefixes are preserved. Cleanup cannot mask transfer failures; errors and exhausted deadlines remain visible in sync diagnostics. <!-- @impl: scripts/rclone-conflict-cleanup.sh::cleanup_rclone_conflicts -->

Startup and baseline remote cleanup use the remaining transfer-attempt deadline after local cleanup; ordinary remote cleanup uses the existing 30-second network policy. No additional sync or merge/archive workflow starts. The newer canonical file survives genuine divergence, but eligible loser copies are intentionally discarded under [REQ-STOR-054](../../sdd/spec/storage.md#req-stor-054-post-sync-rclone-conflict-copy-cleanup). <!-- @impl: entrypoint.sh::initial_sync_from_r2 --> <!-- @impl: entrypoint.sh::establish_bisync_baseline --> <!-- @impl: scripts/rclone-conflict-cleanup.sh::cleanup_rclone_conflicts -->

Pi transcript conflict copies are always deleted locally and purged from their R2 session prefix under [REQ-STOR-051](../../sdd/spec/storage.md#req-stor-051-pi-transcript-conflict-cleanup). They are excluded from synchronization, so a failed remote purge cannot restore or nest stale copies; the purge retries with the next regular bisync.

Disk-full/preallocation errors latch a block across later missing-listing failures, preventing repeated automatic resync. Free **local container disk** space, then click the storage browser's cloud **Sync now** button to authorize recovery. Another disk-full failure blocks again; success resumes periodic sync. Deleting from R2 alone does not immediately free local space, and resync merges one-sided files rather than reconstructing deletion history. When a running session has failed-sync metrics, the storage browser shows the existing recovery notice and retry action; retained failure metrics on non-running sessions do not display that notice. [REQ-STOR-003](../../sdd/spec/storage.md#req-stor-003-bidirectional-sync-every-15-minutes-with-manual-triggers).

Newest file wins (`--conflict-resolve newer`). `--resilient` + `--recover` handle transient bisync failures (e.g., interrupted transfers, listing mismatches) without losing deletion tracking. The sync daemon retries two minutes after a failure (or sooner if manually triggered via the storage panel); successful cycles retain the 15-minute cadence. `--max-delete 100` (percentage, not an absolute file cap) on ALL bisync commands (`establish_bisync_baseline` and `bisync_with_r2`) allows compaction and bulk workspace deletions to propagate. Final bisync at shutdown runs via the DO-side synchronous drain (`POST /internal/final-sync`, 120s budget) before stop — not the legacy SIGTERM-trap watchdog (see [AD57](../decisions/README.md#ad57-135-second-shutdown-budget-for-final-bisync)). All bisync commands use `--ignore-checksum` to prevent false hash-mismatch aborts - rclone post-transfer MD5 verification fails when files change during sync.

`--check-sync=false` disables rclone's post-sync listing validation on both `establish_bisync_baseline` and `bisync_with_r2`. The validation compares local/remote file listings after sync - if files change on R2 during the sync (e.g., another active session writing), the listings diverge and rclone exits with code 7 (critical abort). This was the most common trigger. With `--check-sync=false`, drift is caught by the next 15-minute cycle (or sooner via Sync-now).

`--retries 3 --retries-sleep 10s` on both functions adds bisync-level retries for transient R2 API failures. Each bisync invocation retries up to 3 times with 10s sleep between attempts, before the daemon-level retry logic even kicks in.

**Consecutive failure recovery:** The daemon tracks consecutive bisync failures. After 3 consecutive failed cycles, after each invocation's bounded internal retries are exhausted, the daemon falls back to `establish_bisync_baseline` (which uses `--resync`) to re-establish clean bisync state. `--resync` merges both sides (files present on only one side get copied to the other), so this is a last resort. The counter resets to 0 on successful sync or successful fallback only. A failed or timed-out fallback sets it to 2, so one more failed cycle retries resync. A timed-out fallback publishes `timeout`, not `success`. Resync failures are logged with full command output. Each of up to three baseline attempts receives a renewed 600-second (10-minute) timeout; this is not one 600-second total deadline.

**After consecutive failure recovery:** Transient file errors (encryption mismatch, size mismatch, hash mismatch) are handled by `--resilient` + `--recover` flags and the resync fallback in the daemon. Vanishing-file errors are handled by the per-session recovery filter (see below). A planned `nuke_corrupted_r2_files` function that would scan all R2 objects and delete unrecoverable ones was considered but not implemented; encryption-mismatch orphans from older sessions remain in R2 until manually deleted.

**Bisync exit code handling:** `bisync_with_r2()` uses a temp file approach instead of `| tee` to capture both output and exit code. Piping through `tee` swallows the rclone exit code (the pipe's exit code is `tee`'s, not rclone's), masking bisync failures and breaking error detection in the daemon loop. Both functions redirect with `> "$FILE" 2>&1` (not `2>&1 > "$FILE"`). The old order sent stderr to the parent process's stdout (lost) and only captured stdout in the file. rclone outputs errors and verbose info to stderr, so all diagnostic output was invisible in `/run/codeflare/sync/sync.log`.

**Shutdown backstop on timeout:** Baseline timeout still sets `/run/codeflare/sync/bisync-initialized` so shutdown can attempt its best-effort final sync. The flag does not establish that the baseline or final transfer completed. <!-- @impl: entrypoint.sh::establish_bisync_baseline --> <!-- @impl: entrypoint.sh::shutdown_handler -->

### Vanishing-file recovery

When bisync/resync fails because a transient file was listed but deleted before rclone could copy it (error: `failed to open source object: lstat ... no such file or directory`), the system automatically:
1. Parses the rclone error output for the failing file path
2. Adds it to a session-scoped recovery filter at `/run/codeflare/sync/recovery-filters.txt`
3. Clears stale bisync locks
4. Retries the baseline operation within its up-to-three-attempt loop; the periodic daemon instead makes one immediate vanished-file retry before counting a failed cycle

Only non-workspace files are auto-excluded. If the vanishing file is under `workspace/` (user code), the system retries without excluding - the file likely reappeared after a save operation completed. Known ephemeral files (`.claude/mcp-*.json` - MCP auth cache that exists for milliseconds) are statically excluded to prevent the race condition entirely.

The recovery filter file starts empty on every container start and is never synced to R2. Applicable recovery rules are composed ahead of positive persistence rules in the effective policy used by bisync/resync; they are not passed as a later flag family that an earlier positive rule can bypass.

**Daemon always starts:** The bisync daemon starts unconditionally after the baseline attempt - even if all baseline recovery attempts fail. A dead daemon means zero sync for the entire session. The daemon has its own recovery loop (vanishing-file recovery on each cycle + consecutive failure → resync fallback after 3 failures). This ensures sync can recover mid-session even if startup sync was disrupted.

---

<a id="troubleshooting"></a>
## Failure Diagnosis and Recovery

- **Storage panel doesn't show a file I just created in the terminal**

    The periodic bisync runs every 15 minutes (see [AD56](../decisions/README.md#ad56-15-minute-bisync-cadence-with-manual-triggers)). Click the **Sync-now** button (cloud-sync icon in the storage panel toolbar) to trigger an immediate bisync across all your running sessions. Status surfaces in the button tooltip ("Synced N sessions" / "No running sessions to sync" / "Sync errors"). A `'not-running'` result can reflect retryable unavailable/503 feedback, not confirmed native exit or necessarily hibernation. Opening a public tab or a no-start probe cannot create a replacement runtime. Use an authorized Start/recovery action when needed; a subsequently admitted startup baseline restores admitted R2 state.
### Bisync empty listing

Initial `establish_bisync_baseline()` uses `--resync`. During steady state, exit code 7 without a prior listing triggers immediate baseline re-establishment because an ordinary retry cannot use absent state.

When listing state exists, resilient/recover handling and vanished-file repair run first. The daemon uses resync only after three consecutive unrecoverable failures. See [REQ-STOR-045](../../sdd/spec/storage.md#req-stor-045-bisync-baseline-recovery) AC1-AC2 and [AD125](../decisions/README.md#ad125-bounded-automatic-resync-after-exhausted-recovery).

- **`lstat: no such file or directory` bisync failure**

    A transient file was listed by rclone then deleted before the copy completed. Automatically recovered: the system parses the error, adds the file to `/run/codeflare/sync/recovery-filters.txt`, clears bisync locks, and retries (up to three baseline attempts, but one immediate periodic-daemon retry). Check `/run/codeflare/sync/sync.log` for `[sync-recovery] Excluded vanished file:` entries. A failed periodic retry enters consecutive-failure handling; an exhausted baseline returns failure. See [Vanishing-file recovery](#vanishing-file-recovery) and [AD43](../decisions/README.md#ad43-parse-and-exclude-vanishing-files-before-escalating-to-nuke).
- **Transfers 0 files**: Filter order indeterminacy from mixed `--include`/`--exclude`. Use `--filter` flags instead.
- **Slow sync**: Switch to `SYNC_MODE=metadata` or manually clean large repos from R2.
- **Missing secrets**: Check `startup-status` response `details.syncError` for the missing variable.
- **Session-delete spinner takes ~2 minutes**

    The Container DO `destroy()` shares a 135-second cap across teardown, including a live drain of up to 120 seconds (`POST /internal/final-sync`) before signalling stop. Admitted, nonexcluded edits reach R2 only if that sync succeeds; the spinner is not durability proof. A failed or timed-out drain leaves recent edits at risk on ephemeral disk; see [Vault finalization warning](vault.md#persistence-and-finalization-req-vault-006). Routine on sessions with large pending writes. See [AD57](../decisions/README.md#ad57-135-second-shutdown-budget-for-final-bisync).
- **Search button is missing from the storage panel**

    Sync now occupies the toolbar slot; there is no search button. The underlying search-by-name filter remains in `storageStore.searchFiles`, but its presence is not an exposed toolbar feature. See `web-ui/src/components/storage/StorageToolbar.tsx` and `web-ui/src/components/StorageBrowser.tsx`.

---

## File Browser (REQ-STOR-016)

A pending managed-environment update does not block uploads or deletions of ordinary user files outside managed namespaces. Requests that may touch managed resources—including parent-folder deletions and mixed selections—retain managed readiness and policy checks. The guarded namespaces include managed-release roots, legacy `.agents/` and coordinator `.codeflare/`; a nonempty request bypasses readiness only when every validated key and deletion prefix is outside all of them. Downloads remain available subject to administrator restrictions; encryption-migration locks still apply to mutations ([REQ-ENTERPRISE-030](../../sdd/spec/storage.md#req-enterprise-030-managed-resource-storage-enforcement)).

Storage lists persisted R2 objects via the Worker, not live container files. Code mode includes **Storage Browser** below the Dashboard overview; Vibe retains **Storage Usage** without the browser. From a session header, **Storage** opens a popover on tablet and desktop or a full-width bottom sheet on phones. Both use a single 90%-opaque background behind the listing and controls.

**In-session controls.** Inside a folder, use the up arrow below **Storage Browser** or choose a parent in the path. **Sync now** requests a sync with running sessions. **Refresh** reloads the R2 listing without starting a sync. **Hidden** toggles dotfiles and dotfolders. **New folder** and **Upload** use the current folder.

Choose **Select** to show checkboxes on the right. Click a row or use its checkbox to select it instead of opening it. Shift-click extends the selection. The footer counts files and folders together. **Download** saves only selected files, subject to [download policy](#enterprise-download-policy-on-entry). **Delete** asks before removing selected files and folders, including their contents. Cancel to keep the selection. After a partial deletion, [failed items stay selected](../../sdd/spec/storage.md#req-stor-267-standalone-storage-selection) for retry unless you changed the selection. Deselect the last item to hide the footer, or turn off **Select** to clear the selection and resume browsing.

<a id="standalone-storage-placement"></a>

**Check standalone Storage placement and [sizing (REQ-STOR-265)](../../sdd/spec/storage.md#req-stor-265-standalone-storage-sizing-and-scrolling).** In Pi Web and Classic, open **Storage** at 1024 and 820 CSS px. Check the panel opens 8 CSS px below the trigger with their right edges aligned, even over a split pane. Resize from 641 to 640 CSS px: the panel switches to a bottom sheet that grows upward. At 390 px check it clears the safe area. In Classic and populated Vibe, open a large folder, scroll to the final file and return. The panel grows then shrinks without moving the workspace. Check that the [dialog (REQ-STOR-266)](../../sdd/spec/storage.md#req-stor-266-standalone-storage-dialog) receives focus, has no header X, and returns focus to the trigger on Escape or an outside click or tap.

At each width, check **STORAGE BROWSER** and compare a populated folder with Dashboard. Expect one path and the same right-aligned `count | size`. Compare a single-digit count with a three-digit count. Both should have 4 px gaps around `|` and no reserved space for wider values. Use the folder icon for special-folder help.

Open a deeply nested folder whose path overflows the row below the title. Scroll the path to both ends and confirm Up stays fixed at the left. Include a long filename to check row overflow. Verify that all six labeled actions fit above the rows without an inset frame. Select two rows. Verify that the right-hand checkboxes stay visible and the [selection footer (REQ-STOR-267)](../../sdd/spec/storage.md#req-stor-267-standalone-storage-selection) shows **2 selected**, **Download** and **Delete** together. Scroll to the last file without moving the footer, then turn off **Select**. The footer should disappear without leaving a gap.

In a scrolled folder, open a screenshot in a new tab and return, including in Samsung Internet. Verify the same file rows remain in place and another screenshot opens during reconnect. Escape or tap outside; another tab return must not reopen Storage. Browser Back to Dashboard must dismiss it.

On a phone, open **Storage** from the session header, not the **Files** tab in Chat. Use the same short listing (five folders and one file) in empty Vibe, populated Vibe and Code. The sheet should end just below the last row, allowing for the safe area, and stay anchored at the visible bottom as the keyboard opens and closes. Empty Chat stays centered and does not limit the sheet.

Check that the filename stays on one line with `modified time | size` to its right, including with Select on. Open a large folder, scroll, and return: the sheet shrinks again. Use browser Back to return to Dashboard while Storage is open. The session sheet and backdrop must disappear. Check the separate Dashboard browser in Code mode for matching folder totals.

In a short split in a test session, select a file and simulate a sync failure. Scroll the controls to read the notice, then reach Download and Delete in the footer without activating them. Scroll the files independently to the last row. Reduce the available height to 104 px: the panel itself can scroll to expose either region. Restore the height and check that controls stay pinned again. At 184 px, simulate a multiline folder listing error, read the full message and use Retry to reload the folder.

**Dashboard rows.** The toolbar starts at `~/`. A folder's full home-relative path is its name, including at depth and for dotfolders. The root display mapping applies to descendants (`workspace/project/` → `~/Workspace/project`), but navigation and totals use the original R2 prefix. This is not a case-insensitive alias: the actual Linux workspace is `/home/user/workspace`. Folders have no subtitle. Use a special folder’s icon for its sync explanation. <!-- @impl: web-ui/src/components/storage/FileList.tsx::folderShortPath -->

A folder shows `file count | size` only for an exact match in the validated totals. Blank means unknown or pending, including an always-visible root without matching data. `0 | 0 B` means a confirmed empty folder. No row starts a separate request. Files show their name and `modified time | size`. Dashboard sizes use powers of 1024 and up to two decimals. Unlike the [GitHub Browser clone control](terminal-and-ide.md#github-and-storage-workspace), Storage metadata is informational. <!-- @impl: web-ui/src/components/storage/FileList.tsx::FileList -->

Both folders and files occupy one line with 44 px targets. On desktop and tablet the list scrolls above 264 px; on phones the active face including its heading and controls fits within 75% of the viewport height. These limits do not truncate the inventory. <!-- @impl: web-ui/src/styles/storage-browser.css::.storage-drop-zone -->

**Long labels.** In the Dashboard browser and standalone Storage panel, overflowing folder paths and filenames start at the beginning. After two seconds in view, the text scrolls left to reveal the end. Short labels, icons, dates and sizes stay still. Reduced motion skips the animation. In the standalone panel and phone sheet, filenames stay on one line. Modification time and size sit to the right at the same text size, even while the name scrolls.

Opening a folder scrolls an overflowing breadcrumb to its end once on desktop, tablet, and mobile. Reduced motion reveals it without animation. The current crumb exposes its full path in the hover title and accessible description. Scroll back to select a parent folder. [Breadcrumb navigation](../../sdd/spec/storage.md#req-stor-261-storage-breadcrumb-navigation)

Clicking a file opens it inline in a new browser tab (served with an XSS-safe
Content-Type + `nosniff`) rather than downloading it.

### Append-only pagination ([REQ-STOR-018](../../sdd/spec/storage.md#req-stor-018-file-browser-pagination-is-append-only-and-recoverable))

The Worker returns one page from the signed-in owner's bucket, with R2's continuation token when present. The default maximum is 200 entries per request. <!-- @impl: src/routes/storage/browse.ts::app --> <!-- @impl: src/lib/r2-client.ts::parseListObjectsXml --> While a page is truncated, the list keeps a visible continuation action available even when its content is too short to scroll; reaching the real `.storage-drop-zone` bottom invokes the same action automatically. The store requests one continuation at a time and appends only unseen object keys/prefixes in response order. A browse generation and prefix snapshot reject late success/failure from older navigation; continuation failure leaves existing rows and the token intact for explicit retry. <!-- @impl: web-ui/src/stores/storage.ts::loadMore --> <!-- @impl: web-ui/src/components/storage/FileList.tsx::FileList -->

[Visible Storage entry](../../sdd/spec/storage.md#req-stor-018-file-browser-pagination-is-append-only-and-recoverable) keeps the current folder. Opening the panel or showing the Dashboard Storage face at least five minutes after the last listing attempt, even a failed one, can quietly refresh the first page: old rows stay visible while the request runs, and a successful response replaces that page. No timer reloads it. A closed Storage panel or hidden Storage face does not fetch files. <!-- @impl: web-ui/src/components/StoragePanel.tsx::StoragePanel --> The first continuation attempt, including a failed one, prevents automatic replacement. Navigation and immediate manual Reload still start a new listing generation. The end of the list offers continuation retry without hiding loaded rows.

In the Storage Browser, the [stats read](../../sdd/spec/storage.md#req-stor-056-background-statistics-preserve-the-file-listing) runs on visible entry, explicit Reload, or a change that invalidates totals, not on a timer. Browser entry requests stats independently of the listing freshness check. The [Dashboard card](#storage-quota-req-stor-006-req-stor-014) can load them without opening the browser. Pending or failed stats leave the current folder usable. A mutation, changed ancillary totals or a replacement response without detail clears obsolete folder figures. <!-- @impl: web-ui/src/components/StorageBrowser.tsx::StorageBrowser --> <!-- @impl: web-ui/src/stores/storage.ts::fetchStats -->

**Traversal safety.** The browse endpoint (`src/routes/storage/validation.ts::validateKey`)
validates every requested prefix and rejects parent-directory (`../`) references, so a
probe cannot escape the user's bucket root — a rejected prefix causes the endpoint to
return an error response (4xx) rather than any listing.

<a id="enterprise-download-policy-on-entry"></a>
### Enterprise download policy ([REQ-ENTERPRISE-019 AC2](../../sdd/spec/storage.md#req-enterprise-019-view-only-storage-download-disable))

Entering visible Storage checks the current owner’s profile. Storage cancels a pending download if its target or surface changes during verification. Changing a bulk selection cancels it even if you select the same files again. <!-- @impl: web-ui/src/components/StorageBrowser.tsx::handleDownloadSelected --> If verification fails, the click makes no download request; click again to retry. A verified view-only policy shows the administrator-disabled notice. The server independently enforces the configured policy. <!-- @impl: web-ui/src/App.tsx::AppContent --> <!-- @impl: web-ui/src/lib/download.ts::createStorageDownloadPolicy -->

---

## Storage verification

The [bisync shell-behavior suite](../../host/__tests__/entrypoint-bisync-behavior.test.js) is standalone, excluded from Host CI, and cited by [REQ-STOR-003](../../sdd/spec/storage.md#req-stor-003-bidirectional-sync-every-15-minutes-with-manual-triggers) and [REQ-STOR-045](../../sdd/spec/storage.md#req-stor-045-bisync-baseline-recovery). The [S3 bisync fixture](../../scripts/ci/rclone-bisync-s3.py) cited by [REQ-STOR-258](../../sdd/spec/storage.md#req-stor-258-home-cache-exclusion) is standalone and not run by current CI. A suite link does not establish execution.

## Storage manual acceptance procedures

These are methods, not executed receipts or permission to run them. Obtain explicit authorization for isolated disposable identities, buckets, sessions, faults and exact cleanup; never use production or ordinary user data. Use existing authenticated interfaces and preserve admission, encryption and managed-resource guards. Operational preparation remains with the linked private runbooks.

Record the exact build, requirement/AC, synthetic fixture identity, nonsecret digests, elapsed time and observed result. PASS requires the stated observable outcomes; a violation is FAIL. Missing authorization, fixture capability or independent observation is BLOCKED, never success. Do not promote Status merely because a procedure exists.

### Dashboard Storage row acceptance

For [REQ-STOR-264](../../sdd/spec/storage.md#req-stor-264-dashboard-storage-rows-and-bucket-usage), open **Code → Storage Browser** on desktop and phone. Repeat with Dashboard tips off.

1. Check root, nested and dotfolder paths. Each appears once, with no purpose subtitle. Check a long path and filename, including rows initially below the fold. Each should reveal its end after two seconds in view without moving the other columns.
2. Open a special folder’s explanation by keyboard and touch without entering the folder; dismiss it and verify folder navigation still works.
3. Compare an exact folder total, a confirmed empty folder (`0 | 0 B`), and a pending or unmatched prefix (blank, no separator). Check [spacing and hover](terminal-and-ide.md#github-panel-geometry-acceptance).
4. Totals are not buttons or tab stops. Enter a folder; the usage card must still report the whole bucket.
5. Compare files modified four weeks ago: expect `4w ago | 0 B` and `4w ago | 1.46 KB` for 0 and 1,500 bytes. Without a valid timestamp, expect size alone. Check file opening separately from download.
6. Check Sync now, hidden items, selection, New Folder, Upload and Refresh remain reachable. Select a disposable item and inspect the conditional delete and download controls without submitting.
7. Leave Code and return; the previous selection must not be actionable. Check the [standalone panel](#standalone-storage-placement) separately: the same 1,500-byte file shows `4w ago | 1.5 KB`.

### REQ-STOR-004 startup restore acceptance

Steps 4–10 also verify [REQ-STOR-262](../../sdd/spec/storage.md#req-stor-262-isolated-unreadable-r2-objects).

1. Prepare an admitted nonempty R2 fixture file absent from a fresh disposable container. Use an approved bucket-scoped transport control to delay restore after terminal-listener readiness; do not stall a shared endpoint.
2. Start normally. Observe listener, restore and subsequent startup events. Release the response and compare restored bytes. PASS requires post-restore configuration and agent usability to wait for successful restore; listener readiness alone is insufficient.
3. In a separate stalled-listing case, confirm the existing 120-second overall bound, recorded timeout, and no workspace startup or outbound sync. A listing failure is not a degraded restore of isolated files.
4. Return repeated `500` or `503` for one ordinary fixture object while a sibling serves normally. The failing GET gets at most two attempts in five seconds, the sibling restores, and startup reports one unavailable file.
5. Serve a healthy body whose first byte arrives within five seconds but whose complete stream takes longer. Verify complete bytes. Separately, verify one `429` followed by success recovers, while repeated `429` remains an error.
6. Leave the skipped copy absent and delete an already-synced healthy file locally. Run ordinary and final sync. Independently verify the skipped object remains and the healthy file is absent from R2. <!-- @impl: entrypoint.sh::bisync_with_r2 -->
7. Rebuild with `rebuilt`; trigger **Sync now**. Have the fixture edit to `edited during repair` once the first PUT starts, then release it within the five-second repair budget. Independently read back `rebuilt` before another cycle. <!-- @impl: image/r2-restore-quarantine.mjs::repair -->
8. Once **Sync now** re-enables, trigger it again. Verify the second PUT sends `If-Match` with the first PUT’s acknowledged ETag. Independently read back `edited during repair`. Record BLOCKED if the fixture cannot verify timing or the condition.
9. In a separate disposable case with one omitted key, lift its read fault without rewriting or rebuilding it. Stop, then Start into a fresh bootstrap. Verify original bytes and no restore warning. Confirm ordinary bisync saves a fresh edit.
10. Change the remote ETag before repair. Verify both versions survive and the unavailable-file warning remains. Separately, fail replay on another object and verify no omission becomes active.

### REQ-STOR-005 final persistence acceptance

For [REQ-OPS-010 AC1](../../sdd/spec/operations.md#req-ops-010-graceful-container-shutdown-preserves-data), inspect the existing candidate image's configuration and its matching packaged entrypoint. Compare the declared stop signal with the signals registered by the shutdown trap. Pass only when the image declares a signal the trap catches. A missing image or unverified entrypoint identity leaves this check unverified; a source Dockerfile alone does not identify what an existing image contains.

1. After successful restore/baseline and an observed ordinary-sync completion, create a nonempty admitted fixture file. Record its digest and independently confirm R2 has not received it before requesting Stop.
2. Use normal `POST /api/sessions/:id/stop`, not Kill or direct signals. Observe successful final sync and confirmed lifecycle stop; a stop response alone is not durability evidence.
3. Independently download the exact key after shutdown. PASS requires matching bytes and publication attributable to the final drain, not an earlier periodic sync. Missing/corrupt bytes fails; unsuccessful sync or unavailable independent readback cannot pass this success case.
4. Correlate existing teardown timings with the shared 135-second cap and the primary live drain's allocated bound of up to 120 seconds, further limited by remaining teardown time. <!-- @impl: src/container/container-lifecycle.ts::destroy --> <!-- @impl: src/container/container-metrics.ts::FINAL_SYNC_BUDGET_MS -->
   - SIGTERM starts no fresh orchestrator budget: the shell trap is a best-effort backstop with its own watchdog, not an extension of the DO deadline. Failed or exhausted drain may lose last writes; only the independent final-byte comparison qualifies persistence. <!-- @impl: entrypoint.sh::shutdown_handler -->

### Session replacement storage acceptance

For SESSION-009 AC5, reuse the final-persistence procedure above with an authorized nonempty fixture in an always-synced, non-managed path. Record the exact bucket, key and digest. After normal graceful destruction, create the next authorized session for the same owner, bucket and workspace; do not copy the fixture or substitute a bucket. Pass only if R2 and the restored file retain the original bytes after the old session is gone. Missing authorization/readback is blocked, not a pass.

For [REQ-SEC-005 AC5](../../sdd/spec/security.md#req-sec-005-r2-files-encrypted-at-rest-with-sse-c-when-operator-configures-an-encryption-key), use that same lifecycle with an already SSE-C-enabled disposable bucket: an operator key is configured and the bucket regime does not suppress SSE-C. Do not enable encryption, migrate objects or expose key/configuration values to manufacture this case. Privately confirm the effective rclone SSE-C configuration and retain only an enabled/AES256 boolean. <!-- @impl: entrypoint.sh::create_rclone_config --> Observe initial encrypted restore without a prompt; edit the admitted fixture, wait for a successful ordinary periodic cycle and independently read back its matching digest using authorized SSE-C access.

Make a second distinct edit after that cycle, confirm its digest is not yet in R2, then use normal Stop and independently verify the shutdown transfer's exact digest before replacement-session restore. Require existing authorized transfer/encryption observations for each phase, not just a configuration anchor or readable local file.

PASS requires encrypted initial, periodic and shutdown transfers plus matching restored identity without a user encryption prompt; failed transfers, prompts or byte mismatches FAIL. Missing authorization, encryption-specific observations or independent readback BLOCK this case. This authored method remains unexecuted; protected lifecycle evidence requires later authorization.

### R2 provider SSE-C protection

For [REQ-SEC-005 AC6](../../sdd/spec/security.md#req-sec-005-r2-files-encrypted-at-rest-with-sse-c-when-operator-configures-an-encryption-key), use a separately authorized disposable bucket and a known nonempty SSE-C-protected fixture. Compare its R2 dashboard name, size, and metadata with the fixture. Using approved R2 access, confirm the read with the customer key matches the fixture digest and the same read without it is specifically refused for SSE-C. Do not record key material. Missing fixture, authorization, or provider observations means blocked; header construction alone does not qualify.

### REQ-STOR-006 quota admission acceptance

Use an authorized isolated SaaS/non-enterprise fixture with prepared tier and cache state. Changing billing/tier configuration needs separate permission; a missing cache or enterprise bypass cannot qualify this check.

1. With known-size objects and a finite resolved quota, request `GET /api/storage/stats`. Verify usage and maximum against the fixture, then confirm an otherwise eligible under-limit New Session request succeeds. Use approved traces to verify cached usage supplies admission.
2. Refresh an over-limit fixture's stats, then request New Session. PASS requires an understandable storage-quota refusal and no new record. Another admission error or an empty cache does not establish quota enforcement.
3. Use a prepared resolved-unlimited fixture whose usage exceeds the finite case. PASS requires an unlimited readout and no storage-quota refusal. Do not erase a stored field to simulate unlimited when default merging would restore a finite cap.
4. For zero quota, use prepared zero-cap fixtures or retained authorized Create records with zero cached bytes and with one cached byte.
   - The zero-use case must create a session row; the nonzero case must return a quota refusal without creating one.
   - If neither fixture nor readback exists, leave the zero-cap case unverified; do not change billing or quota state to create evidence.

Wrong totals, over-limit admission or cross-user state is FAIL. Missing trace access is BLOCKED for the cache-source predicate. The stats response fixture asserts usage counts and bytes, not the configured quota; the manual comparison must establish both. The dedicated [Create-route tests](../../src/__tests__/routes/session-public-d1.test.ts) cover the zero-cap cases; they do not refresh usage or introduce upload gating. Automated default inheritance remains separate.

### REQ-STOR-007 upload and preview acceptance

1. Upload known nonempty bytes with authenticated `POST /api/storage/upload` JSON `{key, content}`, where content is base64. Independently download the encoded exact key. PASS requires matching bytes, key and reported size; rejection does not qualify storage.
2. Prepare a small text object with an actual supported text Content-Type; simple upload stores octet-stream, so a filename suffix is insufficient. Preview through `GET /api/storage/preview?key=...`; PASS requires JSON text content and matching metadata.
3. Preview non-text and oversized text fixtures. Both must return metadata without inline content.
   - The automated boundary cases cover an exact 1 MiB body and a stream exceeding 1 MiB despite a missing or smaller HEAD length. This is the JSON preview endpoint, not the inline-download viewer.

### REQ-STOR-008 multipart and shared limit acceptance

1. As disposable identity A, initiate with `{key}`, upload a nonempty base64 part with `{key, uploadId, partNumber: 1, content}`, then complete with `{key, uploadId, parts: [{partNumber: 1, etag}]}` through the corresponding `/api/storage/upload/*` endpoints.
2. PASS requires independently observed stored-part bytes or matching completed-download bytes. A returned upload ID/ETag alone is insufficient. Keep ordinary fixture keys outside managed namespaces and retain only nonsecret evidence.
3. In a fresh A window, interleave legitimate upload phases against the shared 60-per-60-second allowance. Prepare valid phase inputs before exhaustion. PASS requires alternate phases to return 429 with retry/limit guidance after aggregate exhaustion, not separate allowances.
4. Verify B's independent first request remains eligible and A recovers after its actual window expires. Unrelated errors or crossing a window boundary cannot qualify throttling. Abort only known disposable incomplete uploads when permitted, under explicit cleanup authorization.
5. For durable binding, inspect authorized retained records for the same upload ID before and after coordinator reconstruction. Match the durable owner and receipt key, object key, regime and generation.
   - A matching part must remain eligible; retained stale/mismatched attempts must show refusal without changed part bytes.
   - The [native-storage fixture](../../src/__tests__/container/storage-multipart-durable.test.ts) covers fresh coordinator construction, not hosted eviction or platform RPC.
   - If a retained hosted record lacks the relevant fields or body readback, leave that observation unverified. Do not submit cross-owner or stale-ID requests during record inspection.

The browser still cleans up ordinary failures before sending Complete, but does not auto-abort after a restart refusal or unconfirmed Complete. In the latter case, check whether the object already appeared, then use the upload queue's **Abort upload** confirmation only if recovery is intended. The queue action is available in the current page; the server's pending-completion fence is durable and does not depend on the queue. <!-- @impl: web-ui/src/stores/storage.ts::uploadFiles --> <!-- @impl: web-ui/src/stores/storage.ts::abortUnconfirmedUpload -->

### REQ-STOR-009 tutorial recreation acceptance

Use an authorized disposable bucket with no concurrent session writes. Authorize the exact tutorial keys and overwrite explicitly; automatic non-overwriting startup seeding is a separate method, not a selectable flag on the recreation endpoint.

1. Make a known synthetic edit to one tutorial, then fetch storage stats to warm a fresh cache reflecting that edit. Keep the following operations inside that cache window.
2. Use Recreate Docs & Examples or authenticated `POST /api/storage/seed/getting-started`. PASS requires success, reported written keys and independently readable recreated tutorial content replacing the synthetic edit; a success response alone is insufficient.
3. Read stats before the original cache expires. PASS requires the recreated content's current totals, not the pre-recreation cached totals. Wrong content/totals is FAIL; unavailable independent readback or an expired observation window is BLOCKED.

Startup seeding under [REQ-STOR-009](../../sdd/spec/storage.md#req-stor-009-getting-started-docs-auto-seeded-on-first-session) AC5 uses the `gettingStartedSeeded` preference. It writes the marker only after a successful non-overwriting seed and retries at a subsequent start if success was not recorded. <!-- @impl: src/routes/container/lifecycle-init.ts::ensureBucketAndSeed -->

No ordinary user edits, other object keys, seed-complete marker or upload state is cleared for this check. Automatic retry, idempotency and rate-limit evidence remain the linked automated methods.

### REQ-STOR-014 cached statistics acceptance

Use an authorized isolated bucket with a prepared inventory exceeding one listing page and known total bytes. Keep one Worker location and record the cache window; external fixture writes and tutorial overwrites require their own authorization. No instrumentation or protected run is authorized here.

1. Request `GET /api/storage/stats` with an absent or aged-out stats entry so the endpoint has to list the prepared inventory. PASS requires complete inventory counts and bytes across pages; a fresh cache hit does not exercise listing.
2. Make an authorized external fixture-object change without using an invalidating application endpoint. Before cache expiry, the stats read retains cached totals; after expiry, it reflects the change. Wrong totals or indefinite stale results fail.
3. Separately warm the cache before successful upload, delete, and authorized tutorial recreation. The next stats read within the cache window must reflect each change.
   - Upload small files rapidly. Require success for each upload, exactly one correctly sized listing entry per file, and correct counts and bytes on the first stats read. A failed response fails acceptance even if R2 stored the file.
   - Automated cases also check that a failure after dispatching prefix deletes clears the aggregate while a listing failure before any delete leaves it alone.
4. On a cache hit, compare the returned quota with the cached fixture and use existing authorized observations to confirm no tier-configuration resolution. If those observations are unavailable, record BLOCKED for that internal predicate rather than inferring it from latency.

**Upload recovery:** Check the listing before resubmitting a failed upload. R2 may already have saved the file. After a successful PUT or multipart completion, the Worker retries a throttled cache delete after waits of 1, 2, 4 and 8 seconds. It never repeats the upload. A final throttle or any other invalidation failure returns an error.

**Stats refresh:** If KV throttles a cache fill, the stats endpoint returns the complete scan, including available folder totals and quota. It does not retry the write because a later upload could invalidate the scan during that wait. The next cache miss scans again. Other cache write errors still fail the request.

The ancillary-consumer method is the linked route test, not hot batch polling. The manual checks cover AC1 (complete inventory), AC5 (expiry), AC3 (invalidation) and AC4 (cached quota); authored steps are not passing evidence.

### REQ-STOR-015 per-user sync limit acceptance

1. Use isolated A/B identities with working KV limiting and no stress bypass. Prefer no running sessions to avoid transfer fan-out; any necessary live fixture effects require separate authorization.
2. Send six sequential authenticated `POST /api/sessions/sync` requests inside A's fresh 60-second window, then a seventh. PASS requires six admitted requests and a 429 `RATE_LIMIT_ERROR` with limit 6, remaining 0 and retry guidance.
3. While A is exhausted, verify B remains eligible; retry A after window expiry. Cross-user exhaustion or failure to recover fails. Never rewrite limiter keys to manufacture a result.

### REQ-STOR-027 Integration replacement-container marker acceptance

1. Use an authorized disposable Integration bucket and a repository/PR fixture whose exact head genuinely completed its applicable review. Acknowledge through the existing completion action; record marker identity, mode, `reviewedAt` and digest without forging completion.
2. Observe prompt local acknowledgement without a review-specific sync. Let ordinary cadence or final Stop publish the marker, then independently confirm exact R2 bytes. Direct R2 copying or forced review sync cannot supply this evidence.
3. Replace only the authorized container, retaining bucket and repository/branch/base/head identity. After restore, PASS requires unchanged marker bytes/timestamp and completion consumption without another acknowledgement; an existing clone at the same identity must agree.
4. Different heads/protected-base identities must not inherit completion. Missing/corrupt markers, wrong identity acceptance or extra review-triggered sync fails. Record the mode exercised; one round trip is not all-mode/device proof. Unavailable safe lookup is BLOCKED.

### REQ-STOR-033 Enterprise Integration interrupted-upgrade acceptance

1. Under the existing private owner runbook, separately authorize an isolated Enterprise Integration bucket, no owning workload, verified applied A/target B and bucket-scoped transport control. Preserve agent selection, mode, resource policy and release identity across retry.
2. Include changed/new target paths and a release-identical markerless user edit. Trigger `/api/storage/seed/agent-configs/upgrade`; allow some B objects to be written and independently verified before the authorized fault interrupts remaining work. Browser cancellation alone is insufficient.
3. Confirm proper partial effects without applied-B publication. Remove only the fixture fault and use Retry upgrade with the same target. PASS requires verified completed objects skipped, remaining changes written, unchanged user edits retained and success-only final B publication.
4. Verify applied/current state and bytes/metadata independently of POST success. Bad-marker skips, replayed completed writes, overwritten unchanged edits or premature publication fails. Do not substitute Recreate, changed identity or manufactured provenance.
5. Existing automated fallback/admission/Recreate checks remain separate. Record concurrency against the six-operation ceiling only when approved traces expose it. If real interruption, scope or observation is unavailable, mark BLOCKED; add no product failpoint or infrastructure.

### Storage breadcrumb browser acceptance

Check [REQ-STOR-261 AC1/AC3](../../sdd/spec/storage.md#req-stor-261-storage-breadcrumb-navigation) in a real browser using an authorized, existing deep folder path. Use phone, tablet, and desktop viewport widths (for example, 375, 768, and 1280 CSS pixels). At each width, choose a path long enough to overflow the breadcrumb; a path that fits cannot qualify the check.

1. Open the deepest folder through Storage. Without manually scrolling, confirm the current crumb is visible at the right end once scrolling settles.
2. Use the browser’s horizontal scrolling control or a touch swipe to bring an off-screen ancestor into view. Select it and verify Storage shows that ancestor’s folder listing.
3. Enable reduced motion, start with the rail away from the end, and repeat the navigation. The current crumb should come into view immediately, without animated scrolling.

Record the build, browser, widths, and input used. Clipping, an unreachable ancestor, or animated scrolling under reduced motion fails the check. If a real browser or overflowing fixture is unavailable, record the check as blocked. Component tests cover scroll intent and ancestor activation, not rendered scrolling.

### REQ-ENTERPRISE-021 migration progress acceptance

Use an already authorized isolated fixture prepared under the owner runbook. Do not toggle shared policy, create faults, or edit state. Missing active or halted fixtures remain blocked.

This procedure observes the wire projection ([REQ-ENTERPRISE-021 AC5](../../sdd/spec/storage.md#req-enterprise-021-governed-mode-migration-safety-and-access-boundary)), Dashboard status and creation gating ([REQ-ENTERPRISE-304 AC1–AC4 and AC6](../../sdd/spec/storage.md#req-enterprise-304-dashboard-migration-affordance-and-refresh)), and retry announcement and idle spacing ([REQ-ENTERPRISE-323 AC1 and AC4](../../sdd/spec/storage.md#req-enterprise-323-migration-retry-feedback)).

The [Layout fixture](../../web-ui/src/__tests__/components/Layout.test.tsx) checks that retry and clone notices share the overlay, and that switching views preserves the acknowledgment and retry guard (REQ-ENTERPRISE-323 AC5 and AC7; REQ-ENTERPRISE-304 AC5). The [Dashboard fixtures](../../web-ui/src/__tests__/components/Dashboard.test.tsx) cover pending feedback, refusals, and status changes. Neither fixture verifies speech output or browser spacing.

1. On initial load during migration, confirm ancillary status reports `bucketMigrating: true`. When progress is known, it is 0–99 and the disabled control shows the matching `MIGRATING N%`.
2. Keep the page visible. While successive ancillary polls report `bucketMigrating: true`, compare their percentages to the disabled control, including at least one changed value. If no change is observable, record periodic progress as blocked.
3. With no active shutdown or pending Retry, measure the five-second delay from settlement of one Dashboard `batch-status` poll to the start of the next, not between ancillary responses. If migration finishes too soon, record cadence as blocked. <!-- @impl: web-ui/src/stores/session-polling.ts::scheduleNextPoll -->
4. Check that no second ancillary request starts when an eligible batch poll reaches ancillary refresh while an earlier request is pending. If no eligible poll reaches refresh during a pending request, mark only the overlap check as blocked. <!-- @impl: web-ui/src/stores/session-polling.ts::refreshSessionAncillaryStatus -->
5. On halt, confirm ancillary status reports `bucketMigrating: true` and `bucketMigrationHaltedAt`, with no `bucketMigrationPercent`.
6. The disabled slot says **MIGRATION HALTED**. Check that the icon has no visible button text and uses **Retry migration** as its accessible name and tooltip. Compare its icon, dimensions, placement, and styling with a separate, already-authorized failed-seed-activation fixture.
7. Agree on an observation window before retrying. Use the [read-only KV diagnostic](troubleshooting.md#new-session-button-stuck-on-migrating-governed-mode) to record the same bucket’s halted checkpoint. Confirm its `updatedAt` matches `bucketMigrationHaltedAt`.
8. Start recording New Session state before triggering the separately authorized retry. Check the response and the activity overlay. Continue to step 9 only if this request is acknowledged.
9. On `202 { success: true }`, keep recording continuously through the first enablement. Find the same bucket’s `ready` checkpoint with a newer `updatedAt` and the expected regime and generation. Use `updatedAt` for freshness, not publication timing. <!-- @impl: src/lib/r2-regime-state.ts::setRegimeState -->
10. On the same timeline, observe the fresh `ready` checkpoint before first enablement or use an approved trace to establish publication order. A checkpoint first seen after enablement does not prove either order.
11. Mark retry gating blocked if first enablement is not observed within the agreed window, or if freshness, continuous coverage, or publication order cannot be established.

If the request is refused, record the reason and check the refreshed status. A refusal for the current halt leaves it in place. If migration is already running, record that separately; it does not prove this request was accepted.

If the seed fixture is unavailable, mark only visual parity blocked; do not create a fault. Fail visual parity if the icon, dimensions, placement, or styling differs. Independently fail the halted-fixture label check for visible button text or a wrong accessible name or tooltip.

For the announcement check, start listening with a screen reader before the authorized retry in step 8. While the pending message is visible, confirm the reader says **Retrying migration** without moving focus to the message. Fail if the visible update is not announced with a working setup. Mark this check blocked if the screen reader or an observable pending interval is unavailable. Record the browser and screen-reader versions.

With Recent Sessions present and no retry, recovery, or intervening notice visible, use the browser inspector without editing the page. Measure from the bottom of the New Session controls row to the top of the Recent Sessions section. The baseline is one computed Dashboard column row gap in that viewport. Fail if the empty retry status adds space beyond that gap; mark the check blocked if the fixture state is unavailable.

Fail for an incorrect migration flag, a percentage on halt, an invented, out-of-range or mismatched progress value, or New Session becoming enabled before verification.

Record build, nonsecret fixture identity, response timing and observed labels. These UI checks do not by themselves establish encryption conversion, drain completion or live storage preservation; their automated methods and separate acceptance boundaries remain unchanged.

<a id="specification-coverage"></a>
## Requirement and Source Map

| Storage concern | Requirements | Source owner | Evidence |
|---|---|---|---|
| Persistent workspace and restore | REQ-STOR-002/004/011 | entrypoint sync functions and storage mode resolver | Startup/baseline and scope tests |
| Final persistence drain | [REQ-STOR-005](../../sdd/spec/storage.md#req-stor-005-graceful-shutdown-performs-final-sync) | `Container.destroy()` → `drainFinalSync`; entrypoint is backstop | Final-sync endpoint/result and lifecycle tests |
| Seed/transcript policy | REQ-STOR-010/012/052 | seed generator, transcript cleanup, and session compactor | Generated inventory, deterministic archive, and cleanup behavior |
| Explicit sync | [REQ-STOR-015](../../sdd/spec/storage.md#req-stor-015-explicit-sync-trigger-from-ui) | storage route, host endpoint, sync daemon | Trigger/result contract tests |
| File browser | REQ-STOR-016/018/[265](../../sdd/spec/storage.md#req-stor-265-standalone-storage-sizing-and-scrolling) | storage routes and UI browser state | Traversal, pagination, recovery and panel sizing tests |
| Encryption regime | Storage/Vault SDD | governed migration engine and R2 configuration | Mode/status evidence; private rollout values stay private |

---

## Managed-Resource Sync Policy ([REQ-STOR-031](../../sdd/spec/storage.md#req-stor-031-managed-resource-container-sync))

Protected managed environments restore one canonical `.codeflare/managed-paths.json` before baseline. The entrypoint verifies its exact digest, release, mode, schema, and canonical bytes, then excludes managed exact paths from every bisync, including paths also matched by a positive namespace rule. Exclusive mode also excludes each governed resource root. Initial authoritative restoration is distinct from the protected baseline and ordinary sync; missing or incomplete required protection does not permit unrestricted fallback. Mutable transition removes stale local policy/filter state before baseline. These filters keep normal bisync convergent; Worker-side mutation denial remains authoritative if root tampers with them. Exclusive enablement is destructive for personal objects inside governed roots and must reconcile only while the user's sessions are stopped.

<a id="startup--steady-state-sync-performance"></a>
## Performance Characteristics

Six startup costs and stale-state risks are controlled by [REQ-STOR-017](../../sdd/spec/storage.md#req-stor-017-faster-startup-sync--bisync-head-storm-fix--governed-mode-preseed-bake), [REQ-STOR-256](../../sdd/spec/storage.md#req-stor-256-image-seed-relay-cache-reuse-and-prewarm-priority), and [REQ-STOR-257](../../sdd/spec/storage.md#req-stor-257-retired-pi-extension-sync-exclusion-and-baked-pruning):

- **Bisync compares via server-modtime (AD88, all modes).**

    Both `rclone bisync` invocations in `entrypoint.sh` (the retrying `--resync` baseline and steady-state cycle) pass `--use-server-modtime` and `--checkers 64`. Recovery baselines use `--resync-mode newer`, so repairing missing listings converges from the newer side instead of rewriting every local object to R2. `--use-server-modtime` compares the `LastModified` already returned by the bulk `--fast-list` instead of issuing one mtime HEAD per object, eliminating the per-cycle HEAD storm (the dominant steady-state cost).

    The pinned `scripts/patch-rclone-bisync.py` patch records each completed transfer's actual destination timestamp rather than copying the winning source timestamp into both baselines. It verifies upload metadata against HEAD, then reads at most one exact-key LIST result for that completed destination to retain R2’s fractional timestamp. A key, ETag or size mismatch fails closed; `--s3-no-head` is incompatible with this bookkeeping. No all-object HEAD scan or post-sync bulk rebaseline is added.

    The required Rclone bookkeeping CI lane reproduces the original bug, exercises isolated S3 transfers, same-size edits and conflicts, and measures LIST/HEAD requests. A version or source-anchor mismatch fails closed: future rclone bumps require explicit patch revalidation. See [REQ-STOR-042](../../sdd/spec/storage.md#req-stor-042-per-side-sync-change-tracking).
- **Governed Mode delta initial sync (AD90, Governed Mode only).**

    The blocking `initial_sync_from_r2` normally restores the R2 tree into the ephemeral container. In [Governed Mode](#governed-mode-r2-sse-c-disabled) the entrypoint lays the image-baked seed (see [Preseed](preseed.md)) into the user home first, then runs initial sync with `--checksum` (usable MD5 ETags, available only when SSE-C is off), so unchanged seed files are skipped and only user deltas transfer. Under SSE-C, no bake is laid down and rclone compares size plus modification time. A differing modification time detects a same-size R2 change that `--size-only` missed; equal size and modification time do not guarantee that changed content is detected. <!-- @impl: entrypoint.sh::initial_sync_from_r2 -->
- **Managed Pi extension relay (mode-specific ownership).**

    Without remote curation, `entrypoint.sh` calls `relay_managed_pi_extensions()` before the bisync `--resync` baseline to re-lay image-baked managed Pi extension bytes over the post-sync `~/.pi/agent/extensions/` tree. This keeps the on-disk bytes equal to the build — the content precondition for the path-sensitive jiti prewarm cache (see [Container lane](container.md#pi-extension-jiti-transpile-cache-warm-up-ad79)) to hit at runtime. Only managed Codeflare filenames are overwritten; user-added extensions are preserved. With remote curation, the relay preserves release-owned extension bytes and restores only the image-owned `context-mode-runtime.ts` companion required by the managed `/ctx` command. <!-- @impl: entrypoint.sh::relay_managed_pi_extensions -->
- **Retired review paths are excluded from R2 (all modes).**

    The common rclone filter excludes the exact managed paths `.pi/agent/extensions/review-job-helpers.ts`, `review-jobs.ts`, and `review-lane-guards.ts`. Initial restore, the retrying baseline, and steady-state bisync all consume the common filter, so stale bucket objects cannot restore retired review machinery.
- **Retired local copies are pruned before Pi loads (without remote curation).**

    In the baked relay path, `relay_managed_pi_extensions()` removes those same three exact local files before laying down current managed bytes. The pruning list is exact: unrelated user-added extensions remain untouched. Remote curation returns before this local pruning; its release-owned bytes remain authoritative and only declared image companions are restored. Common retired-path sync exclusions still apply to both branches. [REQ-STOR-256](../../sdd/spec/storage.md#req-stor-256-image-seed-relay-cache-reuse-and-prewarm-priority) owns baked cache reuse; [REQ-STOR-257](../../sdd/spec/storage.md#req-stor-257-retired-pi-extension-sync-exclusion-and-baked-pruning) owns the branch-specific pruning and common exclusions. <!-- @impl: entrypoint.sh::relay_managed_pi_extensions -->
- **Background init deprioritization (all modes).**

    The background subshell running the bisync `--resync` baseline, vault seed, and sync/vault daemons runs at `nice 19` / `ionice -c 3` (idle I/O class), yielding CPU and disk priority to concurrent Pi PTY pre-warm independently of deployment resource allocation — whose latency was dominated by contention with the baseline, not by the baseline's own work.

<a id="governed-mode-r2-sse-c-disabled"></a>
## Encryption-Regime Alias

When an enterprise admin enables [Governed Mode](configuration.md#governed-mode-r2-sse-c-disable), the deployment selects plaintext as the R2 target for corporate scanning. The committed regime remains per bucket; an owning workload can defer conversion, and skipped oversized objects can retain the prior regime. Each bucket's actual encryption regime + any in-flight migration is tracked by a per-bucket **state object** (`r2-regime:<bucket>` — `{status: ready|migrating|mixed-recovery, regime, from?, to?, generation, cursor?, phase?, drained?, leaseExpiresAt?, keyMd5?, stuckCount?, lastFailedKey?}`; it replaced the old boolean `UserPreferences.r2SseRegime` marker, a boolean being unable to describe a partially in-place-migrated bucket).

Dashboard `ancillary-status` and Operator session bootstrap can advance eligible migration in resumable chunks; the D1-only `batch-status` poll cannot. <!-- @impl: src/routes/session/lifecycle.ts::app.get --> <!-- @impl: src/operators/session-bootstrap.ts::bootstrapOperatorSession -->

Eligible objects change regime in place with same-key server-side `CopyObject` and `MetadataDirective=REPLACE`. The bucket regime commits only after HEAD verification of the full eligible set. Objects over the single-copy limit are recorded and skipped. When enabling SSE-C, a default-encrypted empty object can remain unchanged only when a fresh authenticated HEAD without SSE-C confirms exactly zero bytes independently of listing metadata. The exception does not trigger read self-heal under [REQ-ENTERPRISE-021 AC7](../../sdd/spec/storage.md#req-enterprise-021-governed-mode-migration-safety-and-access-boundary). [REQ-ENTERPRISE-020 AC5–AC6](../../sdd/spec/storage.md#req-enterprise-020-governed-mode-re-encrypt-migration-engine)

Verification starts in the same invocation if budget permits. Otherwise, it resumes from the saved checkpoint on the next admitted migration invocation ([REQ-ENTERPRISE-020 AC7](../../sdd/spec/storage.md#req-enterprise-020-governed-mode-re-encrypt-migration-engine)).

Migration lists up to 1,000 entries per page and processes objects with concurrency six. The R2 fetch timeout aborts a request that has not returned response headers. Listing and copy response bodies are read afterward and are not covered by that timer. A failed chunk tries to save its error and release its own lease; if that state write fails, the lease remains recorded until its expiry. The timed-out copy and successor-lease fixtures do not cover stalled bodies or failed release writes ([REQ-ENTERPRISE-302](../../sdd/spec/storage.md#req-enterprise-302-migration-chunk-admission-checkpoint-and-failure-isolation) AC3/AC6). <!-- @impl: src/lib/r2-migration.ts::fetchWithTimeout --> <!-- @impl: src/lib/r2-migration.ts::advanceMigrationChunk -->

Migration defers while D1 records a workload-owning session, even if that runtime is unhealthy or earlier chunks drained. Ownership is rechecked after lease admission and bounded drain, before multipart aborts or object mutations; unknown authority keeps work retryable. A benign drain timeout can proceed only after a fresh no-owner result. Background migration does not destroy owning sessions. Platform writers remain gated `409 BUCKET_MIGRATING` (except explicit matching uncertain-completion abort recovery), and reads use a dual-regime fallback (a stray cross-regime object self-heals via a `mixed-recovery` scan). Session start never performs migration; it rejects an in-flight migration before runtime admission. Record creation and starting its runtime are distinct operations.

<a id="retry-a-halted-storage-migration"></a>
If verification exhausts its retries, the dashboard shows **MIGRATION HALTED** beside the seed recovery icon, labeled **Retry migration** ([REQ-ENTERPRISE-304 AC4–AC7](../../sdd/spec/storage.md#req-enterprise-304-dashboard-migration-affordance-and-refresh)).

Clicking the icon shows **Retrying migration** in the repository-clone activity overlay. The dashboard asks for fresh status after the request settles unless sign-in is required. If the retry was accepted and the same halt is still current, the undismissed overlay says **Retry accepted. Waiting for updated migration status.** See [REQ-ENTERPRISE-323](../../sdd/spec/storage.md#req-enterprise-323-migration-retry-feedback).

Unless dismissed, a refusal appears without waiting for the refresh while the same halt is current. If that halt clears without being replaced and migration is running, **Storage migration is running** replaces the refusal only if the notice remains undismissed. The disabled New Session slot shows **MIGRATING N%** when known, otherwise **MIGRATING**, regardless of dismissal. See [REQ-ENTERPRISE-304 AC3 and AC7](../../sdd/spec/storage.md#req-enterprise-304-dashboard-migration-affordance-and-refresh).

A replacement halt discards the earlier retry's outcome, including a late result ([REQ-ENTERPRISE-304 AC7](../../sdd/spec/storage.md#req-enterprise-304-dashboard-migration-affordance-and-refresh)). If the earlier request is still pending, **Retrying migration** stays visible and cannot be dismissed until the request settles ([REQ-ENTERPRISE-323 AC3](../../sdd/spec/storage.md#req-enterprise-323-migration-retry-feedback)).

If an eligible retry still cannot verify the object, escalate the persistent failure to the deployment administrator ([CON-STOR-001](../../sdd/spec/constraints.md#con-stor-001-r2-regime-migration-boundaries)). A retry restarts the current scan without clearing the write gate or changing the target or generation. Background polling must verify before the bucket becomes ready ([REQ-ENTERPRISE-322](../../sdd/spec/storage.md#req-enterprise-322-owner-authorized-migration-retry)).

Retry refuses a changed policy, invalid or changed key, active or unknown session ownership, or unresolved multipart completion. If the original key identity was never recorded, stop retrying. Collect nonsecret status and error evidence and escalate to the authorized deployment administrator ([REQ-ENTERPRISE-322 AC2](../../sdd/spec/storage.md#req-enterprise-322-owner-authorized-migration-retry)). Do not include raw object keys or credentials, infer the original key from the current key, or edit the checkpoint.

The Storage upload queue can rediscover an uncertain multipart completion after reload. It shows the exact pending object; check whether the file already exists before confirming abort. A stale confirmation cannot abort a replacement pending upload. See [REQ-STOR-008](../../sdd/spec/storage.md#req-stor-008-multipart-upload-for-large-files).

The existing bucket-scoped Container DO serializes platform multipart operations with migration chunks. Upload IDs bind key/regime/generation; verified identity persists durably before KV ready publication. A lost or unverifiable completion retains a durable admission that blocks migration until matching abort evidence settles it. [Multipart upload results](api-reference.md#storage-r2-file-browser) and [REQ-ENTERPRISE-086](../../sdd/spec/storage.md#req-enterprise-086-governed-mode-migration-multipart-safety) own refusal and abort outcomes. Migration preparation lists at most 100 provider uploads without continuation; discovery/abort failure prevents drained/ready publication, and all attempted aborts settle. This is not exhaustive cleanup or a tracker for arbitrary direct R2 uploads. Direct R2 writers must remain quiescent throughout migration maintenance.

Sync behaviour follows the committed regime: rclone drops the SSE-C block from `rclone.conf` and compares by checksum once the bucket is plain. See [AD91](../decisions/README.md#ad91-governed-mode-migration-is-a-verified-gated-chunked-state-machine-replace-copy-not-a-boolean-marker-lazy-reconcile) (migration mechanics; supersedes [AD89](../decisions/README.md#ad89-governed-mode-deployment-wide-r2-sse-c-disable-via-a-kv-toggle-with-lossless-in-place-re-encrypt-migration)) and the [Deployment lane](deployment.md#governed-mode-migration-batch-status-driven).

---

### Committed-regime writer acceptance

For [REQ-ENTERPRISE-300 AC2](../../sdd/spec/storage.md#req-enterprise-300-committed-bucket-regime-for-storage-io), inspect existing, separately authorized disposable-bucket qualification evidence in both committed regimes. This procedure authorizes no policy flip, migration, credential disclosure or user-data write.

1. Enumerate the current platform writer families from source, including direct/multipart uploads, seed/reconciliation writes, owner-scoped artifact writes and container sync. Map every family to its actual write boundary; one upload test does not establish coverage of every writer.
2. Check that each writer's redacted request evidence follows the bucket's committed regime, not an uncommitted deployment target. Encrypted writes require SSE-C; plain writes omit it. Retain only header-presence/regime observations, never encryption keys, and require independent matching-byte readback.
3. Check existing migration-refusal evidence and repeat the writer observations after an authorized regime commit. A missing writer family, regime or readback remains unverified; do not manufacture traffic or alter stored regime state to fill the gap.

## Related Documentation
- [Architecture](architecture.md#container-do-container) - Container DO lifecycle
- [Container](container.md#container-startup) - Startup sync sequence
- [Memory](vault.md#memory-capture-system) - Memory file sync and cleanup
- [Configuration](configuration.md#container-environment) - Sync environment variables
- [Troubleshooting](troubleshooting.md#r2-sync-issues) - Sync troubleshooting
