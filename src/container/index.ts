/**
 * Container Durable Object - internal route response shapes
 *
 * POST /_internal/setBucketName
 *   Request:  { bucketName: string; sessionId?: string; r2AccessKeyId?: string;
 *               r2SecretAccessKey?: string; r2AccountId?: string; r2Endpoint?: string;
 *               workspaceSyncEnabled?: boolean; fastStartEnabled?: boolean;
 *               tabConfig?: TabConfig[] }
 *   Response (200): { success: true; bucketName: string }
 *   Response (409): { error: "Bucket name already set" }  - idempotent; still stores sessionId/prefs
 *   Response (400): { error: string }                     - validation failure
 *   Response (500): { error: "Internal error" }
 *
 * PUT /_internal/setSessionId
 *   Request:  { sessionId?: string }
 *   Response (200): { success: true }
 *   Response (500): { error: "Internal error" }
 *
 * GET /_internal/getBucketName
 *   Response (200): { bucketName: string | null }
 *
 * The class below is a thin composition shell (CF-012): per-seam logic lives in
 * container-config.ts (state + setBucketName/getBucketName/updateEnvVars/
 * ensureVaultKey), container-router.ts (typed internal-route dispatch, CF-016),
 * container-lifecycle.ts (onStart/collectMetrics/destroy/onStop/onError), and
 * container-interception.ts (the outbound-HTTPS interception registry wired
 * pre-start).
 */
import { parseStoredSyncPolicyMode } from '../lib/sync-policy';
import { McpPortalState, decryptMcpRecord, mcpRecordContext, type McpFence, type McpPendingInput, type McpCallbackBinding } from '../lib/mcp-portal-state';
import { runOwnedUserCleanup, type CleanupResult } from '../lib/user-cleanup';
import { refreshCloudflareDeployKeys, revokeCloudflareConnection } from '../lib/cloudflare-token';
import { CloudflareCredentialStore, CloudflareCredentialWriteRefused, readCloudflareKeysForCleanup, type CloudflareCredentialRevision, type CloudflareDeployKeys } from '../lib/deploy-credentials';
import { Container } from '@cloudflare/containers';
import { captureRawValue } from '../../host/src/operator-raw-logging';
import { DispatcherSdkStorageError, handleDispatcherSdkCredentials, type DispatcherSdkCredentialResult, type SdkStorageScope, type SdkCredentialAuthority } from '../operators/dispatcher-sdk-storage';
import { PiSurfaceSchema, type Env, type ManagedResourcePolicy, type PiSurface, type SessionWorkspace, type TabConfig, type TerminalMode, type UserPreferences } from '../types';
import { PI_WEB_REQUEST_ID, piWebDiagnosticId, piWebDiagnosticKind, piWebDiagnosticOperation, piWebTransportEvidence } from './pi-web-diagnostics';
import { isPiWebEligible, isPiWebPath, isPiWebStopRequest, matchesPiWebGeneration, PI_WEB_FAILURE_HEADER, PI_WEB_GENERATION_HEADER, PI_MODE_RECEIPT_PATH, PiModeReceiptSchema, piWebAppPrefix, piWebSessionId } from './pi-web';
import type { PiDefaultSource } from '../lib/personal-pi-policy';
import { getContainerId, type OperatorLoggingContext, type PiWebReadAuthority } from '../lib/container-helpers';
import { readBoundedResponse } from '../lib/bounded-stream';
import { getR2Config } from '../lib/r2-config';
import { readCachedScopedR2Token } from '../lib/r2-admin';
import { getOrImportKey } from '../lib/kv-crypto';
import { getPreferencesKey } from '../lib/kv-keys';
import { getCachedActiveManagedRelease } from '../lib/managed-release-active';
import { createHash } from 'node:crypto';
import { AGENTS_SEEDED_CONFIGS } from '../lib/agent-seed.generated';
import { getBucketOwnerStub, loadEnterpriseRouteConfig } from '../lib/access';
import { isEnterpriseMode } from '../lib/subscription';
import { GITHUB_REFRESH_UNAVAILABLE, resolveGithubToken } from '../lib/github-token';
import { githubOAuthEntrypoint } from './github-oauth-entrypoint.mjs';
import { hasConfirmedRetrySnapshot, mergeNeedsRetry, queuedStopTrigger, snapshotPattern, terminalFenced, type SessionShutdown } from '../lib/session-shutdown';
import { DEFAULT_ROUTE_CONTEXT_WINDOW, SESSION_ID_PATTERN } from '../lib/constants';
import { HERMES_UPLOAD_HOST, HermesRetention, isHermesUploadKey, type HermesAdmission, type HermesWriter } from '../lib/hermes-retention';
import { getR2Url } from '../lib/r2-client';
import { HERMES_ADAPTER_KEY, hermesRetentionR2 } from '../lib/hermes-retention-r2';
import { canonicalJson } from '../lib/reasoning-profiles';
import { runSetupConfiguration, type SetupConfigurationInput } from '../routes/setup/index';
import { getWorkerNameFromHostname } from '../routes/setup/shared';
import { performBucketMultipart, MULTIPART_PENDING_COMPLETION, type BucketMultipartOperation } from '../routes/storage/upload';
import { advanceMigrationChunk, getBucketStorageOwner, getRegimeState, getR2SsePolicyDisabled, regimeForPolicy } from '../lib/r2-migration';
import { computeKeyMd5 } from '../lib/r2-sse';
import { setRegimeState } from '../lib/r2-regime-state';
import type { RegimeState } from '../lib/r2-regime-state';
import { hasOwningSessionContainer } from '../lib/session-helpers';
import { D1SessionRepository, type D1Session } from '../lib/session-repository';
import { AppError, toErrorMessage } from '../lib/error-types';
import { createLogger } from '../lib/logger';
import { hasStrictGatewayEgress } from '../lib/controller-egress';
import { getOrdinarySessionAuthority, getPersonalPiSession, wireContainerInterception, type InterceptionHost } from './container-interception';
import { ownedBrowser, type BrowserOwnerReference, type BrowserOperation } from './container-browser';
import type { OperatorPolicy } from '../operators/policy';
import { parseOperatorPackageResourceProjection, verifyOperatorPackageResourceProjection,
  type OperatorPackageResourceProjection } from '../operators/package-resources';
import { parseOperatorAttachmentProjection, type OperatorAttachmentProjection } from '../operators/attachments';
import type { JwtStampingAuthority, JwtStampingPolicy } from '../operators/jwt-stamping';
import {
  bindOperatorAuthority as contextBindOperatorAuthority,
  configureOperatorContext as contextConfigureOperatorContext,
  restoreOperatorContext as contextRestoreOperatorContext,
  type OperatorContainerProfile,
  type OperatorContextHost,
} from './operator-context';
import {
  validateBucketNameInput,
  type ContainerEnvState,
  type SetBucketNameCreds,
} from './container-env';
import {
  setBucketName as configSetBucketName,
  getBucketName as configGetBucketName,
  updateEnvVars as configUpdateEnvVars,
  refreshMcpPortalConfiguration,
  ensureVaultKey as configEnsureVaultKey,
  type ContainerHost,
} from './container-config';
import { captureMetricsExecution, CONTAINER_POLL_BUDGET_MS, drainAgentEventsBeforeStop, FINAL_SYNC_AUDIT_KEY, SHUTDOWN_REQUESTED_KEY,
  raceBudget, type MetricsPin, type MetricsState } from './container-metrics';
import { dispatchInternalRoute } from './container-router';
import { bindReviewSessionHuman, openReviewSessionHuman } from './review-session-human';
import type { VerifiedHumanAccessClaims } from '../lib/jwt';
import { parseBoundedBoundaryInput, type BoundaryInput } from '../operators/boundary-input';
import {
  onStart as lifecycleOnStart,
  confirmMonitoredExit,
  collectMetrics as lifecycleCollectMetrics,
  destroy as lifecycleDestroy,
  stopSession as lifecycleStopSession,
  killSession as lifecycleKillSession,
  type SessionStopRequest,
  SESSION_LAUNCH_GENERATION_KEY,
  onStop as lifecycleOnStop,
  onError as lifecycleOnError,
  type LifecycleHost,
  type LifecycleLogContext,
  type PriorFinalSave,
} from './container-lifecycle';

import { HERMES_MERGE_BUDGET_MS, mergeAfterFinalSave, verifiedHermesMerge } from './hermes-shutdown';
import { acceptShutdown, advanceShutdownQueue, MERGE_READBACK_WINDOW_MS, SAVE_READBACK_WINDOW_MS, raceAbort, transitionShutdown,
  type ShutdownRequest, type ShutdownAcceptance } from './session-shutdown-queue';

export { validateBucketNameInput };

const SESSION_ID_KEY = '_sessionId';
const TERMINAL_KEEPALIVE_MS = 15_000;
const HERMES_DIRECT_GENERATION_KEY = 'hermes:direct-generation';
const HERMES_WRITER_GENERATION_KEY = 'hermes:writer-generation';
const SHUTDOWN_QUEUE_OWNER = 'shutdown:queue-owner';
const SHUTDOWN_QUEUE_ALARM_MS = 15_000;
const HERMES_DIRECT_LAYOUT_KEY = 'hermes:direct-layout';
const HERMES_PRE_BASELINE_STORE_KEY = 'hermes:pre-baseline-store';
const HERMES_SETTLED_GENERATION_KEY = 'hermes:settled-generation';
const HERMES_RETRY_GENERATION_KEY = 'hermes:retry-generation';
const HERMES_MASTER_ADAPTER = '022e0ccae29f5235e4931829802e5656432111efe83f4c0c07b2cf22f1ca6a75'; // v196
const HERMES_CHECKPOINT_ADAPTER = 'd6e0420a7a73120a48a457f38bce4a941a4c658fb7799ed89f8785f875735395'; // v197 and v198

/**
 * container - Container Durable Object for user workspaces
 *
 * Each session gets one container that persists their workspace via rclone bisync to R2.
 * The container runs a terminal server that handles multiple PTY sessions.
 */
// Class name must be lowercase 'container' to match wrangler.toml class_name
// and existing DO migrations. Renaming would require a destructive migration
// that risks losing all existing Durable Objects. See wrangler.toml migrations.
// The class structurally satisfies ContainerHost / LifecycleHost (used by the
// extracted config/router/lifecycle helpers), but those interfaces include
// SDK-provided members (ctx, env, stop, schedule, ...) whose declared
// visibility on the @cloudflare/containers base class is an implementation
// detail. We therefore delegate with an explicit `as unknown as XHost` cast at
// each call site - the same pattern the previous metricsState getter used -
// rather than an `implements` clause that would couple to the base class's
// member modifiers.
type ExitEvidence = { owner: string; session: string; generation: number; terminationIntentId?: string;
  nativeStopReason?: 'idle' | 'user'; monitorReason?: 'platform' | 'unknown'; awaitingAudit?: true };

export class container extends Container<Env> implements ContainerEnvState {
  #sdkCredentialQueues = new Map<string, Promise<void>>();
  logger = createLogger('container');
  private sessionStartInFlight?: SessionStopRequest & {
    cancellation: AbortController; startup: { ready: boolean }; completion: Promise<void>;
  };
  private sessionConfigurationInFlight?: Promise<Response>;
  private sessionStopInFlight?: SessionStopRequest & { completion: Promise<boolean> };
  private sessionKillInFlight?: SessionStopRequest & { completion: Promise<void> };

  private hermesDirectGeneration?: number;
  hermesUpload?: HermesWriter;
  private hermesAttempt?: { generation: number; abort: AbortController };
  private shutdownQueueInFlight?: Promise<void>;
  private shutdownQueueDirty = false;
  private readonly workspaceSockets = new Set<() => void>();

  // Port where the container's HTTP server listens
  // Terminal server handles all endpoints: WebSocket, health check, metrics
  defaultPort = 8080;

  // SDK's sleepAfter timer is effectively disabled - we pin it to 24h so the
  // SDK never fires onActivityExpired in practice. The real idle detector is
  // collectMetrics(), which polls the in-container /activity endpoint every 60s
  // and explicitly calls stop('SIGTERM') when idleMs > idleTimeoutPref.
  //
  // Why: the pinned Containers SDK refreshes its timer on every WebSocket
  // message in both directions (client<->container)
  // (parseTimeExpression('24h') = 86400s). That means the SDK timer tracks
  // "any activity", whereas we want "user-input activity" - a container running
  // `tail -f` or `yes` should still sleep when the user walks away.
  // collectMetrics reads lastInputAt from the in-container host. That timestamp
  // advances for classified PTY input and client-to-server Browser IDE frames,
  // but not terminal output or server-to-client editor traffic, giving us the
  // required semantics independently of the SDK.
  //
  // NOTE: pinning the SDK timer does NOT stop Cloudflare from reaping an idle
  // container instance at the platform level. That reap arrives as onError
  // (the monitor sees the container gone), NOT onActivityExpired/onStop - see
  // the lifecycle contract above onStart(). It is why containers can stop with
  // none of our timeouts having fired.
  override sleepAfter = '24h';

  // User-configured idle timeout (1h/2h/4h/8h/12h; legacy minute values tolerated). Enforced by collectMetrics,
  // NOT by the SDK. Stored in DO storage under the 'sleepAfter' key for
  // backwards compat with existing sessions created before this refactor.
  //
  // Default is the MAX supported value (12h), not the min. Rationale: this
  // class field is the fallback that wins when (a) the DO is freshly
  // constructed and storage hasn't been populated yet, or (b) a code path
  // skipped the setBucketName flow that writes the user pref. In either
  // case, defaulting LOW would kill the container before the pref could be
  // applied, destroying user work. Defaulting HIGH only lets the container
  // live longer than expected, which is a strictly safer failure mode. The
  // collectMetrics tick re-reads storage as the authoritative source on
  // every fire (60s cadence) so any drift is corrected within one tick.
  idleTimeoutPref: string = '12h';

  // Environment variables - set via property assignment in updateEnvVars()
  // These satisfy the ContainerEnvState interface, so they are not `private`.
  _bucketName: string | null = null;
  _mcpPortals: Array<{ name: string; url: string }> = [];
  _r2AccountId: string | null = null;
  _r2Endpoint: string | null = null;
  /** REQ-ENTERPRISE-016: strict Gateway egress active (enterprise + KV toggle); resolved once in the constructor. */
  _strictEgress: boolean = false;
  /** REQ-ENTERPRISE-018: Governed Mode — this bucket's R2 SSE-C disabled; set per-start from the setBucketName body. */
  _r2SseDisabled: boolean = false;
  _remoteCurationActive: boolean = false;
  _remoteCurationReleaseDigest: string | null = null;
  _remoteCurationManifestDigest: string | null = null;
  _managedResourcePolicy: ManagedResourcePolicy = 'mutable';
  _managedResourcePathsDigest: string | null = null;
  _r2AccessKeyId: string | null = null;
  _r2SecretAccessKey: string | null = null;
  _workspaceSyncEnabled: boolean = false;
  _syncPolicyMode: import('../lib/sync-policy').SyncPolicyMode = 'exclude';
  _fastStartEnabled: boolean = true;
  _tabConfig: TabConfig[] | null = null;
  _openaiApiKey: string | null = null;
  _geminiApiKey: string | null = null;
  _githubToken: string | null = null;
  _cloudflareApiToken: string | null = null;
  _cloudflareAccountId: string | null = null;
  _cloudflareOauthAccountId: string | null = null;
  _encryptionKey: string | null = null;
  _sessionMode: string = 'default';
  _sessionWorkspace: SessionWorkspace = 'terminal';
  _terminalMode: TerminalMode = 'classic';
  _containerAuthToken: string | null = null;
  /**
   * Per-session vault encryption key (REQ-VAULT-008 AC1). 32 random
   * bytes, base64-encoded. Generated on first ensureVaultKey() call,
   * persisted in ctx.storage under 'vaultKey', restored on DO wake.
   * Wiped by destroy() so deletion is forward-secret: a recovered
   * browser profile after session DELETE cannot decrypt the orphaned
   * IndexedDB ciphertext because the only key that ever existed lived
   * in this DO's storage. The Worker /.config proxy reads this via
   * RPC and injects it into SilverBullet's BootConfig so the browser
   * encrypts IDB without prompting the user for a passphrase.
   *
   * Public (not `private`) so the extracted config helpers in
   * container-config.ts can read/write it through the ContainerHost surface.
   */
  _vaultKey: string | null = null;
  _sessionId: string | null = null;
  _userEmail: string | null = null;
  /**
   * The user's matches from the configured Cloudflare user-access group list
   * (REQ-ENTERPRISE-004 revised), populated by the internal-config handler
   * alongside _userEmail. Passed as the LlmInterceptor `groups` prop so
   * cf-aig-metadata carries one tag per configured user group for gateway policy.
   */
  _userGroups: string[] = [];
  /**
   * Enterprise dynamic-route config (REQ-ENTERPRISE-005 revised), populated by the
   * internal-config handler. buildEnvVars fans these to entrypoint.sh as
   * ENTERPRISE_ROUTE_CATALOG / ENTERPRISE_DEFAULT_ROUTE / ENTERPRISE_DEFAULT_REASONING.
   */
  _routeCatalog: string[] = [];
  _allowPersonalPiProviders = false;
  _piDefaultSource: PiDefaultSource = 'managed';
  _defaultRoute: string | null = null;
  _defaultReasoning: string | null = null;
  _routeContextWindows: Record<string, number> = {};
  _routeReasoningLevels: Record<string, string[]> = {};
  _modelDisplayNames: Record<string, string> = {};
  _promptCacheTargets: string[] = [];
  /** REQ-MEM-001 AC4: user's IANA timezone (e.g. "Europe/Zurich"). */
  _userTimezone: string | null = null;
  /** REQ-GITHUB-004: clone directive (repo owner/name + optional ref) for a
   * session created from a repository. Instance memory only; the Worker re-sends
   * it from session KV before each container start. */
  _gitCloneRepo: string | null = null;
  _gitCloneRef: string | null = null;
/** Durable non-secret origin/profile. Raw Access authority remains memory-only. */
  _operatorContainerProfile?: OperatorContainerProfile;
  _operatorPackageResources?: OperatorPackageResourceProjection;
  _operatorAttachments?: OperatorAttachmentProjection;
  _operatorPolicy?: OperatorPolicy;
  _jwtStamping?: JwtStampingPolicy;
  _jwtAuthority?: JwtStampingAuthority;
  _gitCloneTargets: string | null = null;
  /**
   * Timestamp captured at the start of destroy(); read by onStop() to
   * log shutdown elapsed-ms. Helps telemetry decide whether the 135s
   * SIGTERM budget is right or needs another bump. A warn fires inside
   * destroy() at 110s elapsed so sessions approaching the ceiling
   * surface in logs before the 15-min cadence makes them routine.
   *
   * Public so container-lifecycle.ts can read/write it via LifecycleHost.
   */
  _shutdownStartedAt = 0;
  /** Diagnostic identity from existing lifecycle reads, never permission for an effect. */
  _observedLifecycleGeneration: number | null = null;
  _teardownEpoch = 0;
  /** Monotonic usage counter (seconds) - sent to Timekeeper for delta computation */
  _usageSeconds = 0;
  containerStartedAt = 0;
  /** Last seen lastInputAt from /activity - used to detect NEW input for renewal. */
  lastSeenInputAt: number | null = null;
  private monitoredGeneration: number | null = null;
  private pendingExit: ExitEvidence | null = null;
  private static readonly EXIT_OBSERVED_KEY = 'monitoredExitGeneration';

  /** Native Stop proof retains its accepted address/intent after operational cleanup. */
  private async exitEvidenceIsCurrent(evidence: ExitEvidence,
    storage: DurableObjectStorage | DurableObjectTransaction = this.ctx.storage): Promise<boolean> {
    const { owner, session, generation } = evidence;
    if (await storage.get<number>('lifecycleGeneration') !== generation) return false;
    const storedOwner = await storage.get<string>('bucketName');
    const storedSession = await storage.get<string>(SESSION_ID_KEY);
    if (evidence.terminationIntentId !== undefined) {
      return this.env.CONTAINER.idFromName(`${owner}-${session}`).toString() === this.ctx.id.toString()
        && (!storedOwner || storedOwner === owner) && (!storedSession || storedSession === session)
        && (!this._bucketName || this._bucketName === owner) && (!this._sessionId || this._sessionId === session);
    }
    return storedOwner === owner && storedSession === session && this._bucketName === owner && this._sessionId === session;
  }

  /** Own only finite work after success, not a never-settling provider's lifetime. */
  private recordNativeStopExit(evidence: ExitEvidence): Promise<void> {
    const epoch = this._teardownEpoch;
    const work = (async () => {
      const persisted = await this.ctx.storage.transaction(async txn => {
        if (!await this.exitEvidenceIsCurrent(evidence, txn)) return false;
        await txn.put(container.EXIT_OBSERVED_KEY, evidence);
        return true;
      });
      if (!persisted) return;
      await this.reconcileObservedExit({ ownerKey: evidence.owner, sessionId: evidence.session,
        generation: evidence.generation }, () => this._teardownEpoch === epoch, false, true);
    })();
    this.ctx.waitUntil(work);
    return work;
  }

  private async retryObservedExit(
    onObservation?: (incidentId: string | null) => void,
    expected?: MetricsPin,
  ): Promise<boolean> {
    const pending = this.pendingExit;
    if (pending) {
      const persisted = await this.ctx.storage.transaction(async (txn) => {
        if (await txn.get<number>('lifecycleGeneration') !== pending.generation
            || await txn.get<string>('bucketName') !== pending.owner
            || await txn.get<string>(SESSION_ID_KEY) !== pending.session) return false;
        await txn.put(container.EXIT_OBSERVED_KEY, pending);
        return true;
      });
      if (this.pendingExit === pending) this.pendingExit = null;
      if (!persisted) return false;
    }
    const evidence = await this.ctx.storage.get<ExitEvidence>(container.EXIT_OBSERVED_KEY);
    if (!evidence) return false;
    const { owner, session, generation } = evidence;
    if (!await this.exitEvidenceIsCurrent(evidence)) {
      await this.ctx.storage.transaction(async (txn) => {
        const stored = await txn.get<ExitEvidence>(container.EXIT_OBSERVED_KEY);
        if (stored?.generation === generation && stored.owner === owner && stored.session === session
            && stored.terminationIntentId === evidence.terminationIntentId
            && !await this.exitEvidenceIsCurrent(evidence, txn)) {
          await txn.delete(container.EXIT_OBSERVED_KEY);
        }
      });
      return false;
    }
    const matchesExpected = !expected || (expected.ownerKey === owner
      && expected.sessionId === session && expected.generation === generation);
    // Capture the shutdown job before exit confirmation lets the queue clear it.
    let settlementRow: D1Session | null = null;
    const exitReason = evidence.terminationIntentId !== undefined && evidence.nativeStopReason !== undefined
      ? evidence.nativeStopReason : evidence.monitorReason ?? 'unknown';
    const hermesMonitor = evidence.terminationIntentId === undefined
      && await this.canQueueHermesShutdown({ bucket: owner, sessionId: session, generation });
    const confirmed = await confirmMonitoredExit(this.ctx, this.env, owner, session, generation,
      exitReason, (incidentId, row) => {
        settlementRow = row;
        if (matchesExpected) onObservation?.(incidentId);
      }, evidence.terminationIntentId, hermesMonitor ? wasQueued => {
        if (this.hermesAttempt?.generation === generation) this.hermesAttempt.abort.abort();
        if (wasQueued) this.ctx.waitUntil(getBucketStorageOwner(this.env, owner).wakeHermesShutdownQueue(owner).catch(() => {
          this.logger.warn('Shutdown queue wake after container exit failed; alarm will retry');
        }));
      } : undefined);
    let superseded = false;
    let deleted = false;
    if (!confirmed) {
      const current = await new D1SessionRepository(this.env.USAGE_DB).getSession(owner, session);
      deleted = current === null && evidence.terminationIntentId !== undefined;
      // An already-stopped row may have lost the Retry job. It confirms exit, not writer identity.
      if (current?.lifecycleState !== 'stopped' || current.lifecycleGeneration !== generation) {
        superseded = evidence.terminationIntentId !== undefined && (!current
          || current.lifecycleGeneration !== generation || current.lifecycleState !== 'stopping'
          || current.terminationGeneration !== generation || current.terminationIntentId !== evidence.terminationIntentId);
        if (!superseded) return false;
      }
    }
    await this.ctx.storage.transaction(async (txn) => {
      const stored = await txn.get<ExitEvidence>(container.EXIT_OBSERVED_KEY);
      if (stored?.generation === generation && stored.owner === owner && stored.session === session
          && stored.terminationIntentId === evidence.terminationIntentId) {
        // D1 already confirmed this validated exit; teardown may have cleared its operational keys.
        const canSettle = confirmed
          ? await txn.get<number>('lifecycleGeneration') === generation
          : (!superseded || deleted) && await this.exitEvidenceIsCurrent(evidence, txn);
        const stopped = settlementRow as D1Session | null;
        const job = stopped?.shutdown;
        const writerStop = confirmed && job?.teardownClaimed && job.phase.startsWith('finishing')
          && job.sourceGeneration === undefined && job.hermesDisabledAtStartup !== true;
        const exitIntent = evidence.terminationIntentId ?? (writerStop ? stopped?.terminationIntentId ?? undefined : undefined);
        if (canSettle && exitIntent !== undefined) {
          const audit = await txn.get<{ sessionId: string; lifecycleGeneration: number; terminationIntentId?: string }>(FINAL_SYNC_AUDIT_KEY);
          if (audit?.sessionId !== session || audit.lifecycleGeneration !== generation || audit.terminationIntentId !== exitIntent) {
            // A monitor can confirm exit before teardown publishes the audit. Bind the existing proof to this Stop.
            if (evidence.terminationIntentId === undefined) {
              await txn.put(container.EXIT_OBSERVED_KEY, { ...evidence, terminationIntentId: exitIntent, awaitingAudit: true });
            }
            return;
          }
        }
        // Consume exit evidence and settle the writer atomically so interruption can replay both.
        await txn.delete(container.EXIT_OBSERVED_KEY);
        if (canSettle) await this.writeHermesSettlement(txn, session, generation, settlementRow, exitIntent, deleted);
      }
    });
    if (superseded || await this.ctx.storage.get<number>('lifecycleGeneration') !== generation) return false;
    this.monitoredGeneration = generation;
    return true;
  }

  /** Share captured retry context without a logging-only authority read. */
  private async reconcileObservedExit(
    pin: MetricsPin | undefined,
    current: () => boolean,
    replaceSchedule = false,
    exitJustObserved = false,
  ): Promise<boolean> {
    let incidentId: string | null = null;
    let retry = false;
    try {
      // A deliberate Stop erased the operational keys used to restore a metrics
      // pin. Its durable positive evidence is sufficient to address retries.
      if (!pin) {
        const evidence = await this.ctx.storage.get<ExitEvidence>(container.EXIT_OBSERVED_KEY);
        if (evidence?.terminationIntentId !== undefined) {
          pin = { ownerKey: evidence.owner, sessionId: evidence.session, generation: evidence.generation };
        }
      }
      if (await this.retryObservedExit(observed => { incidentId = observed; }, pin)) return true;
      const evidence = await this.ctx.storage.get<ExitEvidence>(container.EXIT_OBSERVED_KEY);
      retry = exitJustObserved || (!!evidence && evidence.generation === pin?.generation);
    } catch {
      this.logger.warn('Container exit confirmation retry failed', {
        sessionId: pin?.sessionId ?? null, lifecycleGeneration: pin?.generation ?? null,
        incidentId, errorClass: 'exit_confirmation_failed',
      });
      retry = true;
    }
    if (!retry || !pin) return false;
    if (current()) {
      const schedule = async () => {
        if (replaceSchedule) this.deleteSchedules('collectMetrics');
        await this.schedule(60, 'collectMetrics', pin);
      };
      const logFailure = () => this.logger.error('Container exit retry alarm unavailable', undefined, {
        sessionId: pin.sessionId, lifecycleGeneration: pin.generation, incidentId, errorClass: 'schedule_failed',
      });
      try { await schedule(); }
      catch (error) {
        logFailure();
        // Preserve the existing warm monitor/metrics second chance for a transient scheduler failure.
        if (current() && (replaceSchedule || exitJustObserved)) {
          try { await schedule(); }
          catch (retryError) { logFailure(); throw retryError; }
        } else throw error;
      }
    }
    return true;
  }

  private async monitorExistingRuntime(verifiedByPort = false, expected?: MetricsPin): Promise<void> {
    const runtime = this.ctx.container;
    const owner = this._bucketName;
    const session = this._sessionId;
    const epoch = this._teardownEpoch;
    const current = () => this.ctx.container === runtime && this._teardownEpoch === epoch
      && this._bucketName === owner && this._sessionId === session;
    if (!runtime || !this._bucketName || !this._sessionId) return;
    const generation = await this.ctx.storage.get<number>('lifecycleGeneration');
    if (!current() || !generation || !Number.isSafeInteger(generation)
        || (expected && (expected.ownerKey !== owner || expected.sessionId !== session || expected.generation !== generation))
        || this.monitoredGeneration === generation
        || (await this.ctx.storage.get<ExitEvidence>(container.EXIT_OBSERVED_KEY))?.generation === generation) return;
    if (!runtime.running && !verifiedByPort) {
      const token = await this.ctx.storage.get<string>('containerAuthToken');
      if (!token) return;
      try {
        const response = await runtime.getTcpPort(8080).fetch('http://container/health', {
          headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000),
        });
        if (!response.ok) return;
      } catch { return; } // Probe failure cannot establish process exit.
    }
    if (await this.ctx.storage.get<number>('lifecycleGeneration') !== generation || !current() || !owner || !session) return;
    this.monitoredGeneration = generation;
    const recordExit = (reason: 'platform' | 'unknown') => {
      if (this.pendingExit && this.pendingExit.generation > generation) return;
      this.pendingExit = { owner, session, generation, monitorReason: reason };
      // Own finite work after positive exit observation, not the monitor's lifetime.
      this.ctx.waitUntil(this.reconcileObservedExit(
        { ownerKey: owner, sessionId: session, generation }, current, false, true));
    };
    try {
      const exit = runtime.monitor();
      void exit.then(() => recordExit('unknown'), error => {
        // Trust explicit exit messages from this attached monitor, including rollouts.
        // Bare numbers, no-instance and transport failures are not proof here.
        const exitCode = error instanceof Error
          ? /^(?:container exited with unexpected exit code:|runtime signalled the container to exit(?: due to a new version rollout)?:)\s*(\d+)$/i.exec(error.message)?.[1]
          : undefined;
        if (exitCode !== undefined && Number.isSafeInteger(Number(exitCode)) && Number(exitCode) >= 0) {
          recordExit(error instanceof Error && /^runtime signalled the container to exit due to a new version rollout:/i.test(error.message)
            ? 'platform' : 'unknown');
          return;
        }
        if (this.monitoredGeneration === generation) this.monitoredGeneration = null;
        this.logger.warn('Container monitor failed', { sessionId: session, lifecycleGeneration: generation,
          incidentId: null, errorClass: 'monitor_failed' });
      });
    } catch {
      this.monitoredGeneration = null;
      this.logger.warn('Container monitor registration failed', { sessionId: session, lifecycleGeneration: generation,
        incidentId: null, errorClass: 'monitor_registration_failed' });
    }
  }

  private _configurationRunning = false;
  private _bucketStorageTail: Promise<void> = Promise.resolve();

  /** One deployment task authority; an interrupted task may only resume its identical input. */
  async configureDeployment(input: SetupConfigurationInput): Promise<Response> {
    const refused = (error: string) => new Response(JSON.stringify({ done: true, success: false, error }) + '\n', {
      headers: { 'Content-Type': 'application/x-ndjson' },
    });
    if (this._configurationRunning) return refused('Setup configuration is already in progress. Please wait and try again.');
    this._configurationRunning = true;
    let handedOff = false;
    try {
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonicalJson({ body: input.body, workerName: getWorkerNameFromHostname(input.requestUrl, this.env.CLOUDFLARE_WORKER_NAME) })));
      const fingerprint = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
      const key = 'setup:admission';
      const prior = await this.ctx.storage.get<{ token: string; fingerprint: string }>(key);
      if (prior && prior.fingerprint !== fingerprint) return refused('An interrupted setup task requires recovery. Retry the same configuration before starting a different configuration.');
      const token = prior?.token ?? crypto.randomUUID();
      await this.ctx.storage.put(key, { token, fingerprint });
      const response = runSetupConfiguration({ ...input, env: this.env }, {
        waitUntil: task => this.ctx.waitUntil(task),
        settled: async (successful, terminalFailure = false) => {
          try {
            // A fresh definite failure permits correction. A retained uncertain
            // task still needs successful same-input convergence, not a later validation failure.
            if (successful || (terminalFailure && !prior)) await this.ctx.storage.transaction(async txn => {
              if ((await txn.get<{ token: string }>(key))?.token === token) await txn.delete(key);
            });
          } finally { this._configurationRunning = false; }
        },
      });
      handedOff = true;
      return response;
    } finally {
      if (!handedOff) this._configurationRunning = false;
    }
  }

  /** DO-local async exclusion; the operation and provider response settle before its successor. */
  private async serializeBucketStorage<T>(operation: () => Promise<T>): Promise<T> {
    const before = this._bucketStorageTail;
    let release!: () => void;
    this._bucketStorageTail = new Promise<void>(resolve => { release = resolve; });
    await before;
    try { return await operation(); }
    finally { release(); }
  }

  private async bindBucketStorageOwner(bucketName: string): Promise<void> {
    const owner = await this.ctx.storage.get<string>('storage:owner');
    if (owner && owner !== bucketName) throw new Error('Bucket storage owner mismatch');
    if (!owner) await this.ctx.storage.put('storage:owner', bucketName);
  }

  private requireShutdownCoordinator(bucket: string): void {
    if (validateBucketNameInput({ bucketName: bucket })
      || this.env.CONTAINER.idFromName(`storage:${bucket}`).toString() !== this.ctx.id.toString()) {
      throw new Error('Shutdown coordinator address mismatch');
    }
  }

  async enqueueHermesShutdown(input: ShutdownRequest): Promise<ShutdownAcceptance> {
    this.requireShutdownCoordinator(input.bucket);
    await this.ctx.storage.put(SHUTDOWN_QUEUE_OWNER, input.bucket);
    // Arm recovery before committing acceptance. A crash between D1 acceptance
    // and the immediate kick must not require another browser request.
    await this.ctx.storage.setAlarm(Date.now() + SHUTDOWN_QUEUE_ALARM_MS);
    const accepted = await acceptShutdown(new D1SessionRepository(this.env.USAGE_DB), input);
    if (accepted.accepted) this.kickShutdownQueue(input.bucket);
    return accepted;
  }

  async wakeHermesShutdownQueue(bucket: string): Promise<void> {
    this.requireShutdownCoordinator(bucket);
    this.kickShutdownQueue(bucket);
  }

  private kickShutdownQueue(bucket: string): void {
    this.shutdownQueueDirty = true;
    if (this.shutdownQueueInFlight) return;
    const completion = (async () => {
      while (this.shutdownQueueDirty) {
        this.shutdownQueueDirty = false;
        await advanceShutdownQueue(this.env, bucket);
      }
    })().catch(() => {
      this.logger.warn('Shutdown queue could not advance; durable state retained');
    }).finally(() => { this.shutdownQueueInFlight = undefined; });
    this.shutdownQueueInFlight = completion;
    this.ctx.waitUntil(completion);
  }

  override async alarm(): Promise<void> {
    const bucket = await this.ctx.storage.get<string>(SHUTDOWN_QUEUE_OWNER);
    // storage:<bucket> does not use the Container SDK's native alarms. Every
    // ordinary session still uses the existing SDK alarm/metrics machinery.
    if (!bucket) { await super.alarm(); return; }
    this.requireShutdownCoordinator(bucket);
    const head = await new D1SessionRepository(this.env.USAGE_DB).shutdownHead(bucket);
    if (!head) return;
    await this.ctx.storage.setAlarm(Date.now() + SHUTDOWN_QUEUE_ALARM_MS);
    this.kickShutdownQueue(bucket);
  }

  async runBucketMultipart(operation: BucketMultipartOperation | Request): Promise<Response> {
    // Request bodies use the existing streaming RPC transport, preserving the HTTP part-size envelope.
    const input = operation instanceof Request ? await operation.json() as BucketMultipartOperation : operation;
    const error = validateBucketNameInput({ bucketName: input.bucketName });
    if (error) throw new Error(error);
    return this.serializeBucketStorage(async () => {
      await this.bindBucketStorageOwner(input.bucketName);
      try { return await performBucketMultipart(this.env, this.ctx.storage, input); }
      catch (cause) {
        if (cause instanceof AppError) return Response.json(cause.toJSON(), { status: cause.statusCode });
        throw cause;
      }
    });
  }

  async retryBucketMigration(bucketName: string, haltedAt: string): Promise<Response> {
    const error = validateBucketNameInput({ bucketName });
    if (error) throw new Error(error);
    return this.serializeBucketStorage(async () => {
      await this.bindBucketStorageOwner(bucketName);
      const refuse = (message: string) => Response.json({ code: 'MIGRATION_RETRY_BLOCKED', error: message }, { status: 409 });
      const state = await getRegimeState(this.env, bucketName);
      const verified = await this.ctx.storage.get<RegimeState>('multipart:regime');
      if (state.status === 'ready' || !state.halted || state.updatedAt !== haltedAt
        || (verified && verified.generation > state.generation)) {
        return refuse('The migration status changed. Refresh the dashboard before retrying.');
      }
      if (state.leaseExpiresAt && state.leaseExpiresAt > Date.now()) {
        return refuse('Migration work is still finishing. Wait a moment and retry.');
      }
      const target = state.status === 'mixed-recovery' ? state.regime : state.to;
      if (!target || target !== regimeForPolicy(await getR2SsePolicyDisabled(this.env))) {
        return refuse('The storage policy changed. Ask your administrator to restore the migration target before retrying.');
      }
      if (!state.keyMd5) {
        return refuse('This migration did not record the original encryption key identity. Ask your administrator to recover the halted migration.');
      }
      try {
        const key = this.env.ENCRYPTION_KEY;
        const fingerprint = key && computeKeyMd5(key);
        if (!fingerprint || fingerprint !== state.keyMd5) {
          return refuse('The original storage encryption key could not be confirmed. Ask your administrator to check the key before retrying.');
        }
      } catch {
        return refuse('The storage encryption key is invalid. Ask your administrator to restore the original key.');
      }
      if (await this.ctx.storage.get(MULTIPART_PENDING_COMPLETION)) {
        return refuse('An upload is awaiting recovery. Resolve it in Storage before retrying migration.');
      }
      try {
        if (await hasOwningSessionContainer(this.env, bucketName)) {
          return refuse('Stop your running sessions before retrying the storage migration.');
        }
      } catch {
        return refuse('Could not confirm that your sessions have stopped. Refresh and retry.');
      }
      // Restart the idempotent scan without clearing the write gate or changing
      // the original direction, key fingerprint, or committed generation.
      await setRegimeState(this.env, bucketName, {
        ...state, halted: false, stuckCount: 0, cursor: null, phase: 'migrate', processed: 0,
        lastFailedKey: undefined, lastError: undefined, leaseExpiresAt: undefined,
      });
      return Response.json({ success: true }, { status: 202 });
    });
  }

  async advanceBucketMigration(bucketName: string): Promise<void> {
    const error = validateBucketNameInput({ bucketName });
    if (error) throw new Error(error);
    await this.serializeBucketStorage(async () => {
      await this.bindBucketStorageOwner(bucketName);
      const verified = await this.ctx.storage.get<RegimeState>('multipart:regime');
      const observed = await getRegimeState(this.env, bucketName);
      if (verified && observed.generation < verified.generation) {
        // Repair an interrupted KV publication from durable verified state, never re-run an older generation.
        await setRegimeState(this.env, bucketName, verified);
        return;
      }
      if (await this.ctx.storage.get(MULTIPART_PENDING_COMPLETION)) {
        this.logger.warn('Multipart completion is uncertain; explicit upload recovery is required before migration');
        return;
      }
      const noOwner = async () => {
        if (await hasOwningSessionContainer(this.env, bucketName)) throw new Error('Session workload owns the bucket');
      };
      await advanceMigrationChunk(this.env, bucketName, {
        drainContainers: noOwner,
        hasHealthyContainer: () => hasOwningSessionContainer(this.env, bucketName),
        beforeReady: ready => this.ctx.storage.put('multipart:regime', ready),
      });
    });
  }

  constructor(ctx: DurableObjectState<Env>, env: Env) {
    super(ctx, env);

    // Load bucket name from storage on startup and update envVars
    this.ctx.blockConcurrencyWhile(async () => {
      this._bucketName = await this.ctx.storage.get<string>('bucketName') || null;
      this._syncPolicyMode = parseStoredSyncPolicyMode(await this.ctx.storage.get('syncPolicyMode'));
      const storedWorkspaceSyncEnabled = await this.ctx.storage.get<boolean>('workspaceSyncEnabled');
      if (typeof storedWorkspaceSyncEnabled === 'boolean') {
        this._workspaceSyncEnabled = storedWorkspaceSyncEnabled;
      }
      const storedFastStartEnabled = await this.ctx.storage.get<boolean>('fastStartEnabled');
      if (typeof storedFastStartEnabled === 'boolean') {
        this._fastStartEnabled = storedFastStartEnabled;
      }
      this._tabConfig = await this.ctx.storage.get<TabConfig[]>('tabConfig') || null;
      const storedSessionWorkspace = await this.ctx.storage.get<SessionWorkspace>('sessionWorkspace');
      this._sessionWorkspace = storedSessionWorkspace === 'vscode' ? 'vscode' : 'terminal';
      const storedTerminalMode = await this.ctx.storage.get<TerminalMode>('terminalMode');
      this._terminalMode = storedTerminalMode === 'herdr' ? 'herdr' : 'classic';
      this._sessionId = await this.ctx.storage.get<string>(SESSION_ID_KEY) || null;
      const restoredGeneration = await this.ctx.storage.get<number>('lifecycleGeneration');
      this.hermesDirectGeneration = await this.ctx.storage.get<number>(HERMES_DIRECT_GENERATION_KEY);
      const writerGeneration = await this.ctx.storage.get<number>(HERMES_WRITER_GENERATION_KEY);
      if (this._sessionId && writerGeneration !== undefined && writerGeneration === this.hermesDirectGeneration) {
        this.hermesUpload = { sessionId: this._sessionId, generation: writerGeneration };
      }
      this._observedLifecycleGeneration = restoredGeneration !== undefined && Number.isSafeInteger(restoredGeneration) && restoredGeneration >= 0
        ? restoredGeneration : null;
      const restoredPin = this._bucketName && this._sessionId && Number.isSafeInteger(restoredGeneration)
        ? { ownerKey: this._bucketName, sessionId: this._sessionId, generation: restoredGeneration! } : undefined;
      this._usageSeconds = await this.ctx.storage.get<number>('usageSeconds') || 0;
      this._userEmail = await this.ctx.storage.get<string>('userEmail') || null;
      // Back-compat: older sessions persisted a single string under 'userGroup'.
      // Prefer the new 'userGroups' list; fall back to coercing the legacy scalar
      // to a one-element array so an in-flight session keeps its attribution.
      const storedGroups = await this.ctx.storage.get<string[]>('userGroups');
      if (Array.isArray(storedGroups)) {
        this._userGroups = storedGroups;
      } else {
        const legacy = await this.ctx.storage.get<string>('userGroup');
        this._userGroups = legacy ? [legacy] : [];
      }
      // REQ-ENTERPRISE-005 (revised): restore the dynamic-route config so a DO wake
      // re-emits the entrypoint env (matches the userGroups / userEmail pattern).
      this._routeCatalog = await this.ctx.storage.get<string[]>('routeCatalog') || [];
      this._allowPersonalPiProviders = await this.ctx.storage.get<boolean>('allowPersonalPiProviders') === true;
      this._piDefaultSource = await this.ctx.storage.get<string>('piDefaultSource') === 'pi-native' ? 'pi-native' : 'managed';
      this._defaultRoute = await this.ctx.storage.get<string>('defaultRoute') || null;
      this._defaultReasoning = await this.ctx.storage.get<string>('defaultReasoning') || null;
      this._routeContextWindows = await this.ctx.storage.get<Record<string, number>>('routeContextWindows') || {};
      this._routeReasoningLevels = await this.ctx.storage.get<Record<string, string[]>>('routeReasoningLevels') || {};
      this._modelDisplayNames = await this.ctx.storage.get<Record<string, string>>('modelDisplayNames') || {};
      this._promptCacheTargets = await this.ctx.storage.get<string[]>('promptCacheTargets') || [];
      // REQ-MEM-001 AC4: restore the user's IANA timezone so the capture
      // pipeline's TZ resolution produces wall-clock filenames after a
      // DO wake (matches the pattern for sessionId / userEmail above).
      this._userTimezone = await this.ctx.storage.get<string>('userTimezone') || null;
      // Restore the container auth token from storage. Without this,
      // every DO wake regenerates a fresh UUID via updateEnvVars() while the
      // container process (which may have been hibernated, not restarted)
      // keeps its old CONTAINER_AUTH_TOKEN env var. Result: DO sends
      // `Authorization: Bearer Y`, container compares against old `X` →
      // `{"error":"Unauthorized"}` on every proxied request until the user
      // recreates the session manually.
      this._containerAuthToken = await this.ctx.storage.get<string>('containerAuthToken') || null;
      // REQ-VAULT-008 AC1: restore the per-session vault key on wake.
      // Generation is lazy (ensureVaultKey()); restore is eager so the
      // Worker /.config proxy can hand it out without ever waiting for
      // a write on the request path.
      this._vaultKey = await this.ctx.storage.get<string>('vaultKey') || null;

      // Restore user-configured idle timeout (survives DO resets).
      // Storage key remains 'sleepAfter' for backwards compat with existing sessions.
      const storedIdleTimeout = await this.ctx.storage.get<string>('sleepAfter');
      if (storedIdleTimeout && /^(5m|15m|30m|1h|2h|4h|8h|12h)$/.test(storedIdleTimeout)) {
        this.idleTimeoutPref = storedIdleTimeout;
      }

      // Resolve R2 config via shared helper (env vars first, KV fallback)
      try {
        const r2Config = await getR2Config(this.env);
        this._r2AccountId = r2Config.accountId;
        this._r2Endpoint = r2Config.endpoint;
      } catch {
        this.logger.warn('R2 config not available, will use empty values in envVars', {
          errorClass: 'r2_config_unavailable',
        });
      }

      // Resolve strict Gateway egress once (REQ-ENTERPRISE-016 AC1) so buildEnvVars emits
      // placeholder R2 creds and the interception registry wires the catch-all without
      // a per-request KV read. Enterprise unreadable/invalid policy resolves true, keeping
      // strict transport and raw-network denial even if Browser owner-reference lookup fails.
      this._strictEgress = await hasStrictGatewayEgress(this.env);
      // REQ-ENTERPRISE-016: when strict Gateway egress is active, also deny the container
      // raw (non-HTTP) egress at the platform. enableInternet=false leaves only ports
      // 80/443 + Cloudflare DNS available — which the catch-all EgressController carries
      // to the Gateway — so raw TCP/UDP (SSH, arbitrary sockets, WireGuard/MASQUE) is
      // fail-closed at the boundary the container cannot manipulate. Left at the platform
      // default (true) when strict is off / non-enterprise, so every other mode is
      // byte-identical to today.
      if (this._strictEgress) this.enableInternet = false;

      // Operator restrictions and package resources are restored before env construction
      // or a later pre-start interception pass. No credential or authority is persisted.
      const [storedPackageResources, storedAttachments] = await Promise.all([
        this.ctx.storage.get<unknown>('operatorPackageResources'),
        this.ctx.storage.get<unknown>('operatorAttachments'),
      ]);
      if (storedPackageResources != null) {
        this._operatorPackageResources = parseOperatorPackageResourceProjection(storedPackageResources);
      }
      if (storedAttachments != null) this._operatorAttachments = parseOperatorAttachmentProjection(storedAttachments);
      await contextRestoreOperatorContext(this.operatorContextHost);
      if (this._operatorContainerProfile) this.enableInternet = false;

      if (this._bucketName) {
        this.logger.info('Loaded bucket name from storage', { bucketName: this._bucketName });
        await refreshMcpPortalConfiguration(this.host);
        this.updateEnvVars();
      }
      const restoration = (async () => {
        if (await this.reconcileObservedExit(restoredPin, () => true)) return;
        await this.monitorExistingRuntime();
      })();
      this.ctx.waitUntil(restoration);
      // Keep startup usable while the required operation retains its DO-owned rejection.
      await restoration.catch(() => undefined);
    });
  }

  /** This DO as the ContainerHost surface the config/router helpers consume. */
  private get host(): ContainerHost { return this as unknown as ContainerHost; }

  /** This DO as the LifecycleHost surface the lifecycle helpers consume. */
  private get lifecycleHost(): LifecycleHost { return this as unknown as LifecycleHost; }

  /** This DO as the InterceptionHost surface the interception registry consumes. */
  private get interceptionHost(): InterceptionHost { return this as unknown as InterceptionHost; }

  /** This DO as the durable operator context surface. */
  private get operatorContextHost(): OperatorContextHost { return this as unknown as OperatorContextHost; }

  /**
   * Parent-only RPC: commit exact owner/activity restrictions before startup.
   * Child requests cannot reach this typed DO method through the HTTP router.
   */
  async configureOperatorContext(profile: unknown, authority: JwtStampingAuthority): Promise<void> {
    await contextConfigureOperatorContext(this.operatorContextHost, profile, authority);
    this.enableInternet = false;
  }

  /** Persist inert, digest-bound package bytes before context/start. */
  async configureOperatorResources(input: unknown): Promise<void> {
    const projection = await verifyOperatorPackageResourceProjection(input);
    await this.ctx.storage.put('operatorPackageResources', projection);
    this._operatorPackageResources = structuredClone(projection);
    this.updateEnvVars();
  }

  /** Persist activity-owned opaque attachment declarations before startup. */
  async configureOperatorAttachments(input: unknown): Promise<void> {
    const projection = parseOperatorAttachmentProjection(input);
    await this.ctx.storage.put('operatorAttachments', projection);
    this._operatorAttachments = structuredClone(projection);
    this.updateEnvVars();
  }

  /** Rebind current exact-human authority after wake without persisting the JWT. */
  bindOperatorAuthority(authority: JwtStampingAuthority): void {
    contextBindOperatorAuthority(this.operatorContextHost, authority);
  }

  /** Parent-only restricted stop: never invokes the ordinary whole-home final bisync lane. */
  async stopOperatorSession(activityId: string, sessionId: string): Promise<'stopped' | 'unknown'> {
    const profile = this._operatorContainerProfile;
    if (!profile || profile.activityId !== activityId || profile.sessionId !== sessionId) {
      throw new Error('Operator session ownership mismatch');
    }
    try {
      await this.superDestroy();
      return 'stopped';
    } catch {
      return 'unknown';
    }
  }

  /** Historical RPC remains fail-closed; application timers now belong to Registry. */
  async armRenovateScan(_input: unknown): Promise<{ ok: false }> {
    return { ok: false };
  }

  /** Consume an old scheduled callback without rediscovery, replay or rearming. */
  async scanRenovate(_delivered?: unknown): Promise<void> {}

  /** Set the bucket name for this container (called by worker on first access). */
  async setBucketName(name: string, r2Creds?: SetBucketNameCreds): Promise<void> {
    await configSetBucketName(this.host, name, r2Creds);
  }

  /** Get the bucket name. */
  getBucketName(): string | null {
    return configGetBucketName(this.host);
  }

  /** Strongly consistent ownership arbitration for one derived R2 bucket. */
  async claimBucketOwner(email: string, allowInitialClaim: boolean): Promise<'owned' | 'conflict' | 'ambiguous'> {
    const normalizedEmail = email.trim().toLowerCase();
    if (!normalizedEmail || normalizedEmail !== email) return 'conflict';

    return this.ctx.storage.transaction(async (txn) => {
      const owner = await txn.get<string>('bucketOwnerEmail');
      if (owner === normalizedEmail) return 'owned';
      if (owner) return 'conflict';
      if (!allowInitialClaim) return 'ambiguous';

      await txn.put('bucketOwnerEmail', normalizedEmail);
      return 'owned';
    });
  }

  private mcpCleanupActive = false;
  private readonly cloudflareCredentialWrites = new Set<Promise<unknown>>();
  private hermesRetention?: HermesRetention;

  private async writeHermesSettlement(txn: DurableObjectTransaction, sessionId: string, generation: number,
    row: D1Session | null, exitIntent?: string, deleted = false): Promise<void> {
    if (!await txn.get<boolean>(HERMES_DIRECT_LAYOUT_KEY)) return;
    const audit = await txn.get<{ outcome: string; sessionId: string; lifecycleGeneration: number;
      terminationIntentId?: string; hermesWriter?: true }>(FINAL_SYNC_AUDIT_KEY);
    if (audit?.outcome !== 'completed' || audit.sessionId !== sessionId || audit.lifecycleGeneration !== generation) return;
    // After Delete, only positive native exit evidence joined to its teardown audit can settle a writer.
    const matchingStop = exitIntent !== undefined && audit.terminationIntentId === exitIntent;
    if (deleted && !matchingStop) return;
    if (isEnterpriseMode(this.env) || row?.shutdown
      || await txn.get<number>(HERMES_WRITER_GENERATION_KEY) === generation) {
      if (row) {
        if (row.lifecycleGeneration !== generation) return;
        // A Retry launched before rollout may have no local generation marker.
        const source = row.shutdown?.sourceGeneration;
        if (source !== undefined && source < generation && !row.shutdown?.resumed) return;
      } else if (!(matchingStop && audit.hermesWriter === true)
        && await txn.get<number>(HERMES_WRITER_GENERATION_KEY) !== generation) return;
    }
    // Headless Retry never writes the session store. Keep the original writer’s proof.
    if (await txn.get<number>(HERMES_RETRY_GENERATION_KEY) === generation) return;
    if (generation > (await txn.get<number>(HERMES_SETTLED_GENERATION_KEY) ?? 0)) {
      await txn.put(HERMES_SETTLED_GENERATION_KEY, generation);
    }
  }

  private async recordHermesSettlement(sessionId: string, generation: number, row: D1Session): Promise<void> {
    try {
      await this.ctx.storage.transaction(txn => this.writeHermesSettlement(txn, sessionId, generation, row));
    } catch { /* Lack of a receipt defers retention, never ordinary lifecycle. */ }
  }

  async hermesWriterExited(bucket: string, writer: HermesWriter): Promise<boolean> {
    const { sessionId, generation } = writer;
    if (!SESSION_ID_PATTERN.test(sessionId) || !Number.isSafeInteger(generation) || generation < 1
      || this.env.CONTAINER.idFromName(`${bucket}-${sessionId}`).toString() !== this.ctx.id.toString()) return false;
    const session = await new D1SessionRepository(this.env.USAGE_DB).getSession(bucket, sessionId);
    // A later generation can only be claimed from confirmed stopped state.
    return !!session && (session.lifecycleGeneration > generation
      || (session.lifecycleGeneration === generation && session.lifecycleState === 'stopped'));
  }

  async hermesWriterSettled(bucket: string, writer: HermesWriter): Promise<boolean> {
    const { sessionId, generation } = writer;
    if (!SESSION_ID_PATTERN.test(sessionId)
      || this.env.CONTAINER.idFromName(`${bucket}-${sessionId}`).toString() !== this.ctx.id.toString()) return false;
    const row = await new D1SessionRepository(this.env.USAGE_DB).getSession(bucket, sessionId);
    if (row?.shutdown && (row.shutdown.phase !== 'merged' || mergeNeedsRetry(row.shutdown))
      && (row.lifecycleGeneration === generation || row.shutdown.sourceGeneration === generation)) return false;
    if (await this.ctx.storage.get<number>(HERMES_SETTLED_GENERATION_KEY) === generation) return true;
    const audit = await this.ctx.storage.get<{ outcome: string; sessionId: string; lifecycleGeneration: number }>(FINAL_SYNC_AUDIT_KEY);
    if (audit?.outcome !== 'completed' || audit.sessionId !== sessionId || audit.lifecycleGeneration !== generation) return false;
    const evidence = await this.ctx.storage.get<ExitEvidence>(container.EXIT_OBSERVED_KEY);
    if (evidence?.awaitingAudit && evidence.owner === bucket && evidence.session === sessionId
      && evidence.generation === generation && evidence.terminationIntentId !== undefined) {
      await this.retryObservedExit().catch(() => false);
      // Exit alone cannot authorize settlement while the matching Stop audit is outstanding.
      return await this.ctx.storage.get<number>(HERMES_SETTLED_GENERATION_KEY) === generation;
    }
    return this.hermesWriterExited(bucket, writer);
  }

  async hermesStoreRetained(bucket: string, sessionId: string): Promise<boolean> {
    if (!SESSION_ID_PATTERN.test(sessionId)) throw new Error('Invalid Hermes session ID');
    await this.verifyMcpOwner(bucket);
    const retention = this.hermesRetention ??= new HermesRetention(this.ctx.storage);
    const retained = await raceBudget(retention.hasStore(sessionId), CONTAINER_POLL_BUDGET_MS);
    if (retained === null) throw new Error('Hermes retention check timed out');
    return retained;
  }

  async putHermesObject(bucket: string, writer: HermesWriter, request: Request): Promise<Response> {
    await this.verifyMcpOwner(bucket);
    const { endpoint } = await getR2Config(this.env);
    const url = new URL(request.url);
    const prefix = `${new URL(getR2Url(endpoint, bucket)).pathname}/`;
    const key = decodeURIComponent(url.pathname.slice(prefix.length));
    if (request.method !== 'PUT' || !url.pathname.startsWith(prefix) || !isHermesUploadKey(writer.sessionId, key)
      || (url.search !== '' && url.search !== '?x-id=PutObject') || request.headers.has('x-amz-copy-source')
      || request.url !== getR2Url(endpoint, bucket, key) + url.search) {
      return new Response(null, { status: 403 });
    }
    const retention = this.hermesRetention ??= new HermesRetention(this.ctx.storage);
    const queued = new AbortController();
    // Expire queued work, but don't cancel a dispatched PUT or release its fence early.
    const upload = retention.withUpload(writer, () => fetch(request, { redirect: 'manual' }), queued.signal);
    this.ctx.waitUntil(upload.catch(() => undefined));
    try {
      const result = await raceBudget(upload, CONTAINER_POLL_BUDGET_MS);
      return result ?? new Response(null, { status: result === null ? 503 : 410 });
    } finally { queued.abort(); }
  }

  async admitHermesStore(bucket: string, writer: HermesWriter, remoteCuration: boolean, deadline: number,
    hadDirectLayout: boolean): Promise<HermesAdmission | 'legacy'> {
    if (!SESSION_ID_PATTERN.test(writer.sessionId) || !Number.isSafeInteger(writer.generation)) return 'deferred';
    await this.verifyMcpOwner(bucket);
    const remaining = Math.min(CONTAINER_POLL_BUDGET_MS, deadline - Date.now());
    if (remaining <= 0 || this.mcpCleanupActive) return 'deferred';
    const signal = AbortSignal.timeout(remaining);
    const regime = await getRegimeState(this.env, bucket);
    if (regime.status !== 'ready') return 'deferred';
    const { endpoint } = await getR2Config(this.env);
    const r2 = hermesRetentionR2(this.env, endpoint, bucket, regime.regime === 'plain', signal);
    const retention = this.hermesRetention ??= new HermesRetention(this.ctx.storage);
    const current = () => new D1SessionRepository(this.env.USAGE_DB).getSession(bucket, writer.sessionId);
    const canAdmit = async () => {
      const session = await current();
      return !signal.aborted && !this.mcpCleanupActive && session?.lifecycleState === 'starting'
        && session.lifecycleGeneration === writer.generation && !session.terminationIntentId;
    };
    if (!await canAdmit()) return 'deferred';
    if (remoteCuration) {
      const installed = await r2.adapterDigest();
      if (installed === HERMES_MASTER_ADAPTER || installed === HERMES_CHECKPOINT_ADAPTER) {
        if (hadDirectLayout || await retention.hasStore(writer.sessionId, true)
          || (installed === HERMES_MASTER_ADAPTER
            && (writer.generation !== 1 || await r2.hasCheckpoint(writer.sessionId)))) return 'deferred';
        return await canAdmit() ? 'legacy' : 'deferred';
      }
      const baked = AGENTS_SEEDED_CONFIGS.find(file => file.key === HERMES_ADAPTER_KEY && file.modes.includes('advanced'));
      if (!baked || createHash('sha256').update(baked.content).digest('hex') !== installed) return 'deferred';
    }
    const writerEvidence = async (prior: HermesWriter, method: 'hermesWriterExited' | 'hermesWriterSettled') => {
      const id = this.env.CONTAINER.idFromName(`${bucket}-${prior.sessionId}`);
      const owner = this.env.CONTAINER.get(id) as unknown as Pick<container, typeof method>;
      return (await raceBudget(owner[method](bucket, prior), Math.max(1, deadline - Date.now()))) === true;
    };
    return retention.admit(writer, {
      canAdmit,
      inventory: r2.inventory,
      observe: r2.observe,
      prefixEmpty: r2.prefixEmpty,
      writerExited: prior => writerEvidence(prior, 'hermesWriterExited'),
      writerSettled: prior => writerEvidence(prior, 'hermesWriterSettled'),
      evict: async prefix => {
        const [before, admitted] = await Promise.all([getRegimeState(this.env, bucket), canAdmit()]);
        if (!admitted || signal.aborted || before.status !== 'ready' || before.generation !== regime.generation) {
          return 'not-started';
        }
        return r2.evict(prefix);
      },
    }, signal);
  }

  private async verifyMcpOwner(owner: string, email?: string): Promise<void> {
    if (typeof owner !== 'string' || !/^[a-z0-9][a-z0-9.-]{0,62}$/.test(owner)
      || !this.ctx.id.equals(this.env.CONTAINER.idFromName(`bucket-owner:${owner}`))) {
      throw new Error('MCP owner identity mismatch');
    }
    const claimed = await this.ctx.storage.get<string>('bucketOwnerEmail');
    if (!claimed || claimed !== claimed.trim().toLowerCase()
      || (email !== undefined && (typeof email !== 'string' || email.trim().toLowerCase() !== claimed))) {
      throw new Error('MCP owner identity mismatch');
    }
  }

  async mcpPortalRead(owner: string, portalName: string) {
    await this.verifyMcpOwner(owner);
    return new McpPortalState(this.ctx.storage).read(portalName);
  }
  async mcpPortalImport(owner: string, portalName: string, expected: McpFence, ciphertext: string) {
    await this.verifyMcpOwner(owner);
    return new McpPortalState(this.ctx.storage).import(portalName, expected, ciphertext);
  }
  async mcpPortalSavePending(owner: string, input: McpPendingInput) {
    await this.verifyMcpOwner(owner);
    return new McpPortalState(this.ctx.storage).savePending(input);
  }
  async mcpPortalConsumePending(owner: string, state: string, binding?: McpCallbackBinding) {
    await this.verifyMcpOwner(owner);
    if (binding && (typeof binding.instance !== 'string' || (binding.issuer !== undefined && typeof binding.issuer !== 'string'))) {
      throw new Error('Invalid MCP callback binding');
    }
    return new McpPortalState(this.ctx.storage).consumePending(state, binding ? async pending => {
      const payload = await decryptMcpRecord<{ instance: string; discovery: { authorizationServerUrl: string } }>(this.env,
        mcpRecordContext(owner, pending.fence.epoch, 'pending', state), pending.ciphertext);
      return !!payload && payload.instance === binding.instance
        && (!binding.issuer || payload.discovery?.authorizationServerUrl === binding.issuer);
    } : undefined);
  }
  async mcpPortalClaimRefresh(owner: string, portalName: string, expected: McpFence) {
    await this.verifyMcpOwner(owner);
    return new McpPortalState(this.ctx.storage).claimRefresh(portalName, expected);
  }
  async mcpPortalReleaseRefresh(owner: string, portalName: string, id: string) {
    await this.verifyMcpOwner(owner);
    await new McpPortalState(this.ctx.storage).releaseRefresh(portalName, id);
  }
  async mcpPortalPublish(owner: string, portalName: string, expected: McpFence, ciphertext: string, refreshLease?: string) {
    await this.verifyMcpOwner(owner);
    return new McpPortalState(this.ctx.storage).publish(portalName, expected, ciphertext, refreshLease);
  }
  async mcpPortalDisconnect(owner: string, portalName: string) {
    await this.verifyMcpOwner(owner);
    return new McpPortalState(this.ctx.storage).disconnect(portalName);
  }
  async mcpPortalBeginOffboarding(owner: string, email: string) {
    await this.verifyMcpOwner(owner, email);
    if (this.mcpCleanupActive) throw new AppError('user_cleanup_incomplete', 503, 'User cleanup already in progress');
    return new McpPortalState(this.ctx.storage).beginOffboarding();
  }
  async mcpPortalCompleteOffboarding(owner: string, operationId: string) {
    await this.verifyMcpOwner(owner);
    if (this.mcpCleanupActive) return false;
    return new McpPortalState(this.ctx.storage).completeOffboarding(operationId);
  }
  async readOwnedCloudflareEpoch(owner: string): Promise<string | null> {
    await this.verifyMcpOwner(owner);
    if (this.mcpCleanupActive) return null;
    return new McpPortalState(this.ctx.storage).activeOwnerEpoch();
  }

  async readOwnedCloudflareRevision(owner: string) {
    await this.verifyMcpOwner(owner);
    return new CloudflareCredentialStore(this.env, owner, this.ctx.storage).snapshot();
  }

  private async withCloudflareCredentialWrite<T>(owner: string, refused: T, perform: (store: CloudflareCredentialStore, current: CloudflareCredentialRevision | null) => Promise<T>, expectedEpoch?: string): Promise<T> {
    if (this.mcpCleanupActive) return refused;
    const previous = Promise.allSettled(this.cloudflareCredentialWrites);
    const write = (async () => {
      await previous;
      await this.verifyMcpOwner(owner);
      const epoch = await new McpPortalState(this.ctx.storage).activeOwnerEpoch();
      if (!epoch || (expectedEpoch !== undefined && expectedEpoch !== epoch)) return refused;
      const store = new CloudflareCredentialStore(this.env, owner, this.ctx.storage);
      let current: CloudflareCredentialRevision | null;
      try { current = await store.settle(); }
      catch { return refused; }
      return perform(store, current);
    })();
    this.cloudflareCredentialWrites.add(write);
    try { return await write; }
    finally { this.cloudflareCredentialWrites.delete(write); }
  }

  async writeOwnedCloudflareDeployKeys(owner: string, keys: CloudflareDeployKeys, expectedEpoch?: string,
    expectedRevision?: string | null): Promise<boolean> {
    return this.withCloudflareCredentialWrite(owner, false, async (store, current) => {
      if (expectedRevision !== undefined && expectedRevision !== (current?.id ?? null)) return false;
      await store.commit(keys);
      return true;
    }, expectedEpoch);
  }

  async settleOwnedCloudflareDeployKeys(owner: string): Promise<boolean> {
    return this.withCloudflareCredentialWrite(owner, false, async () => true);
  }

  async refreshOwnedCloudflareDeployKeys(owner: string, expectedRevision: string | null): Promise<string | null> {
    return this.withCloudflareCredentialWrite<string | null>(owner, null, async (store, current) => {
      if (expectedRevision !== (current?.id ?? null)) return store.reuseRenewal(expectedRevision);
      const keys = await readCloudflareKeysForCleanup(this.env, owner, current);
      if (!keys) return null;
      const refreshed = await refreshCloudflareDeployKeys(this.env, keys);
      if (!refreshed?.cloudflareApiToken) return null;
      await store.commit(refreshed, expectedRevision);
      return refreshed.cloudflareApiToken;
    });
  }

  async disconnectOwnedCloudflareDeployKeys(owner: string): Promise<boolean> {
    return this.withCloudflareCredentialWrite(owner, false, async (store, current) => {
      try {
        const keys = await readCloudflareKeysForCleanup(this.env, owner, current);
        if (keys) {
          await revokeCloudflareConnection(this.env, keys);
          await store.commit({});
        }
        return true;
      } catch (error) {
        if (error instanceof CloudflareCredentialWriteRefused) return false;
        throw error;
      }
    });
  }

  async cleanupOwnedUser(owner: string, email: string): Promise<CleanupResult> {
    // Set before the first await: another live deletion cannot outlast this one
    // and erase a newly provisioned account after its completion.
    const admitted = !this.mcpCleanupActive;
    try {
      if (!admitted) throw new AppError('user_cleanup_incomplete', 503, 'User cleanup already in progress');
      this.mcpCleanupActive = true;
      await this.verifyMcpOwner(owner, email);
      // No new shared-record writes can start; drain admitted writes before revoking or erasing grants.
      await Promise.allSettled(this.cloudflareCredentialWrites);
      const state = new McpPortalState(this.ctx.storage);
      let operationId: string | undefined;
      const credentials = new CloudflareCredentialStore(this.env, owner, this.ctx.storage);
      const result = await runOwnedUserCleanup(email.trim().toLowerCase(), owner, this.env, async () => {
        operationId = (await state.beginOffboarding()).operationId;
        return credentials.settle();
      }, () => credentials.commit({}));
      if (!operationId || !await state.completeOffboarding(operationId)) {
        throw new AppError('user_cleanup_incomplete', 503, 'User cleanup completion could not be confirmed');
      }
      return result;
    } catch (error) {
      // RPC preserves Error.message, not custom AppError fields. Carry only the
      // existing cleanup error contract; the public wrapper restores its type.
      if (error instanceof AppError) {
        throw new Error(`MCP_USER_CLEANUP:${JSON.stringify({ code: error.code, statusCode: error.statusCode,
          message: error.message, userMessage: error.userMessage })}`);
      }
      throw error;
    } finally {
      // Failure releases only live exclusion. Durable admission stays closed.
      if (admitted) this.mcpCleanupActive = false;
    }
  }

  /** Owner metadata only: request-owned Root authority; never starts a container. */
  async dispatcherSdkCredentials(scope: SdkStorageScope, body: unknown,
    authority: SdkCredentialAuthority): Promise<DispatcherSdkCredentialResult> {
    try {
      if (!scope || typeof scope.bucket !== 'string' || !/^[a-z0-9][a-z0-9.-]{1,62}$/.test(scope.bucket)
        || typeof scope.email !== 'string' || !scope.email || scope.email !== scope.email.trim().toLowerCase()
        || !this.ctx.id.equals(this.env.CONTAINER.idFromName(`bucket-owner:${scope.bucket}`))
        || await this.ctx.storage.get<string>('bucketOwnerEmail') !== scope.email) {
        throw new DispatcherSdkStorageError(403);
      }
      const provider = body && typeof body === 'object' && 'providerId' in body ? String(body.providerId) : '';
      const prior = this.#sdkCredentialQueues.get(provider) ?? Promise.resolve();
      let release!: () => void;
      const pending = new Promise<void>(resolve => { release = resolve; });
      this.#sdkCredentialQueues.set(provider, pending);
      let modification: Promise<unknown> = Promise.resolve();
      try {
        await prior;
        return { ok: true, value: await handleDispatcherSdkCredentials(this.ctx.storage, this.env, scope, body, authority,
          pending => { modification = pending; }) };
      } finally {
        // getAuth may return on abort while SDK's 15s refresh still runs.
        // Keep serialization until it settles, without retaining write authority.
        this.ctx.waitUntil(modification.catch(() => undefined).then(() => {
          release();
          if (this.#sdkCredentialQueues.get(provider) === pending) this.#sdkCredentialQueues.delete(provider);
        }));
      }
    } catch (error) {
      if (!(error instanceof DispatcherSdkStorageError)) throw error;
      // Custom exception properties do not survive RPC propagation. Keep the
      // intentional status and existing private error detail in plain data.
      const status = error.status === 409 || error.status === 413 ? error.status : 403;
      const captured = captureRawValue(error);
      // RPC requires ordinary objects, not the safe snapshot's null-prototype dictionaries.
      const cause = captured && typeof captured === 'object' && Object.hasOwn(captured, 'cause')
        ? { cause: JSON.parse(JSON.stringify((captured as Record<string, unknown>).cause)) } : {};
      return { ok: false, status, message: error.message, stack: error.stack, ...cause,
        ...(error.authFailure ? { authFailure: error.authFailure } : {}) };
    }
  }

  /** Update envVars with current bucket name and credentials. */
  private updateEnvVars(): void {
    configUpdateEnvVars(this.host);
  }

  /** Operator-context callback; public only to the extracted trusted helper. */
  refreshEnv(): void {
    this.updateEnvVars();
  }

  /**
   * REQ-VAULT-008 AC1: Return the per-session vault encryption key,
   * generating + persisting on the first call. See container-config.ts
   * ensureVaultKey for the full forward-secrecy + race-guard rationale.
   * Worker callers reach this method via a DO RPC from the /.config
   * proxy handler (REQ-VAULT-008 AC3).
   */
  async ensureVaultKey(): Promise<string> {
    return configEnsureVaultKey(this.host);
  }

  private async workspaceFenced(): Promise<boolean> {
    if (this.hermesDirectGeneration === undefined || !this._bucketName || !this._sessionId
      || this._operatorContainerProfile) return false;
    if (this.hermesAttempt) return true;
    const row = await new D1SessionRepository(this.env.USAGE_DB).getSession(this._bucketName, this._sessionId);
    return this.hermesAttempt !== undefined || terminalFenced(row?.shutdown);
  }

  async publishWorkspaceGraphs({ bucket, sessionId, generation }: SessionStopRequest): Promise<Response> {
    const epoch = this._teardownEpoch;
    const stillOwned = () => this._bucketName === bucket && this._sessionId === sessionId
      && this._teardownEpoch === epoch && !this._operatorContainerProfile && !this._operatorPolicy
      && !this._shutdownStartedAt && !this.sessionStopInFlight && !this.sessionKillInFlight && !this.hermesAttempt;
    const denied = () => new Response(null, { status: 409 });
    if (!stillOwned() || !Number.isSafeInteger(generation) || generation < 1) return denied();
    const [row, currentGeneration, shutdown] = await Promise.all([
      new D1SessionRepository(this.env.USAGE_DB).getSession(bucket, sessionId),
      this.ctx.storage.get<number>('lifecycleGeneration'), this.ctx.storage.get(SHUTDOWN_REQUESTED_KEY),
    ]);
    if (!stillOwned() || currentGeneration !== generation || shutdown != null || row?.lifecycleGeneration !== generation
      || row.lifecycleState !== 'running' || row.boundaryActivityId || row.terminationIntentId || terminalFenced(row.shutdown)) return denied();
    return this.#forwardPrivatePort(new Request('http://container/internal/workspace-ready', { method: 'POST' }),
      undefined, undefined, () => { if (!stillOwned()) throw new Error('Workspace no longer owned'); });
  }

  /** Ordinary forwarding cannot invoke the private shutdown protocol. */
  async forwardExisting(request: Request, loggingContext?: OperatorLoggingContext): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (path === '/internal/workspace-ready' || path === '/internal/startup-clone-complete' || path === PI_MODE_RECEIPT_PATH
        || path === '/internal/hermes-merge' || path === '/internal/hermes-saved-snapshot' || request.headers.has('x-codeflare-hermes-merge')) {
      return new Response(null, { status: 404 });
    }
    const canWrite = !['/health', '/activity', '/internal/runtime-observation'].includes(path)
      && !(path === '/sessions' && request.method === 'GET');
    if (canWrite && await this.workspaceFenced()) return new Response('Session is shutting down', { status: 409 });
    return this.#forwardPrivatePort(request, loggingContext);
  }

  private async admitsPiWeb(url: URL, headers: Headers): Promise<boolean> {
    const sessionId = piWebSessionId(url.pathname);
    const bucket = this._bucketName;
    const generation = Number(headers.get(PI_WEB_GENERATION_HEADER));
    const epoch = this._teardownEpoch;
    const stillOwned = () => this._bucketName === bucket && this._sessionId === sessionId
      && !this._operatorContainerProfile && !this._operatorPolicy && this._teardownEpoch === epoch
      && !this._shutdownStartedAt && !this.sessionStopInFlight && !this.sessionKillInFlight && !this.hermesAttempt;
    if (!bucket || !sessionId || !stillOwned() || !Number.isSafeInteger(generation) || generation < 1
      || headers.get(PI_WEB_GENERATION_HEADER) !== String(generation)
      || !matchesPiWebGeneration(url.pathname, sessionId, generation)
      || headers.get('X-Forwarded-Host') !== url.host
      || headers.get('X-Forwarded-Proto') !== url.protocol.slice(0, -1)) return false;
    const session = await new D1SessionRepository(this.env.USAGE_DB).getSession(bucket, sessionId);
    if (!session || session.lifecycleState !== 'running' || session.lifecycleGeneration !== generation
      || session.terminationIntentId || session.boundaryActivityId || terminalFenced(session.shutdown) || !isPiWebEligible(session)) return false;
    const [storedGeneration, shutdown] = await Promise.all([
      this.ctx.storage.get<number>('lifecycleGeneration'), this.ctx.storage.get(SHUTDOWN_REQUESTED_KEY),
    ]);
    return storedGeneration === generation && shutdown == null && stillOwned();
  }

  /** Parent-only passive app dispatch. The two authority checks still bracket I/O. */
  async forwardPiWebRead(request: Request, authority: PiWebReadAuthority): Promise<Response> {
    const url = new URL(request.url);
    if (typeof authority?.bucket !== 'string' || typeof authority.sessionId !== 'string'
      || typeof authority.email !== 'string' || !authority.email || !Number.isSafeInteger(authority.generation) || authority.generation < 1
      || piWebSessionId(url.pathname) !== authority.sessionId
      || !url.pathname.startsWith(piWebAppPrefix(authority.sessionId, authority.generation))
      || request.headers.get(PI_WEB_GENERATION_HEADER) !== String(authority.generation)
      || (request.method !== 'GET' && request.method !== 'HEAD') || request.headers.has('Upgrade')) {
      return Response.json({ error: 'Invalid Pi web app read' }, { status: 400 });
    }
    const epoch = this._teardownEpoch;
    const stillOwned = () => this._bucketName === authority.bucket && this._sessionId === authority.sessionId
      && this._userEmail?.toLowerCase() === authority.email.toLowerCase() && this._teardownEpoch === epoch
      && !this._operatorContainerProfile && !this._operatorPolicy && !this._shutdownStartedAt
      && !this.sessionStopInFlight && !this.sessionKillInFlight;
    try {
      const ordinary = await getPersonalPiSession(this.interceptionHost, authority, true);
      if (ordinary.generation !== authority.generation || !stillOwned()) {
        return Response.json({ error: 'Pi web generation changed' }, { status: 409 });
      }
    } catch (error) {
      if (error instanceof AppError) return Response.json(error.toJSON(), { status: error.statusCode });
      throw error;
    }
    return this.#forwardPrivatePort(request, undefined, stillOwned);
  }

  /** Low-level port forwarding cannot start a replacement or trust stale SDK state. */
  async #forwardPrivatePort(request: Request, loggingContext?: OperatorLoggingContext,
    stillOwned?: () => boolean, onDispatch?: () => void): Promise<Response> {
    const url = new URL(request.url);
    const stop = isPiWebStopRequest(url.pathname, request.method);
    const piWeb = isPiWebPath(url.pathname);
    const logFailure = (stage: string, cause: string, status: number, error?: unknown) => {
      if (!piWeb || request.signal.aborted) return;
      const transport = piWebTransportEvidence(error);
      this.logger.warn('Pi Web private port failure', { hop: 'durable-object',
        requestId: piWebDiagnosticId(request.headers.get(PI_WEB_REQUEST_ID)),
        kind: piWebDiagnosticKind(url.pathname, request.method), operation: piWebDiagnosticOperation(request.method),
        stage, cause, status, transportCode: transport.transportCode });
    };
    const unavailable = (cause: 'container-not-ready' | 'container-authority' | 'container-port') => new Response('Existing container unavailable', {
      status: 503, ...(piWeb && { headers: { [PI_WEB_FAILURE_HEADER]: cause } }),
    });
    let token: string | undefined;
    try {
      token = await this.ctx.storage.get<string>('containerAuthToken');
    } catch (error) {
      logFailure('load-port-authority', 'container-authority', 503, error);
      if (!stop) throw error;
      return unavailable('container-authority');
    }
    if (!this.ctx.container || !token) {
      logFailure('prepare-private-port', !this.ctx.container ? 'container-missing' : 'port-authority-missing', 503);
      return unavailable('container-not-ready');
    }
    let atPort = false;
    let response: Response | undefined;
    try {
      request.signal.throwIfAborted();
      // The private port accepts HTTP only. Preserve the public request's path,
      // query, method and upgrade headers, but never forward its HTTPS origin.
      if (piWeb && (!await this.admitsPiWeb(url, request.headers) || (stillOwned && !stillOwned()))) {
        logFailure('admit-private-port', 'authority-changed', 409);
        return Response.json({ error: 'Pi web lifecycle no longer authorized' }, { status: 409 });
      }
      const privateUrl = new URL('http://container');
      privateUrl.pathname = url.pathname;
      privateUrl.search = url.search;
      const forwarded = new Request(privateUrl, request);
      forwarded.headers.delete('x-codeflare-operator-logging');
      if (loggingContext && typeof loggingContext === 'object'
        && Object.keys(loggingContext).length === 3
        && Object.keys(loggingContext).every(key => ['activityId', 'generation', 'loggingEnabled'].includes(key))
        && typeof loggingContext.activityId === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(loggingContext.activityId)
        && Number.isSafeInteger(loggingContext.generation) && loggingContext.generation > 0
        && typeof loggingContext.loggingEnabled === 'boolean' && request.method === 'POST'
        && (url.pathname === '/operator-inference' || url.pathname === '/operator-inference/profile')
        && !url.search && !url.hash
        && request.headers.get('x-codeflare-operator-activity') === loggingContext.activityId
        && request.headers.get('x-codeflare-operator-generation') === String(loggingContext.generation)) {
        forwarded.headers.set('x-codeflare-operator-logging', loggingContext.loggingEnabled ? 'on' : 'off');
      }
      forwarded.headers.set('Authorization', `Bearer ${token}`);
      // `running` can itself transiently read false after DO reconstruction.
      // Only an answer from the existing private port proves it survived.
      atPort = true;
      const port = this.ctx.container.getTcpPort(8080);
      onDispatch?.();
      response = await port.fetch(forwarded);
      atPort = false;
      if (piWeb && (!await this.admitsPiWeb(url, request.headers) || (stillOwned && !stillOwned()))) {
        if (response.webSocket) {
          response.webSocket.accept();
          response.webSocket.close(1000, 'session-shutdown');
        } else if (response.body) {
          void response.body.cancel().catch(() => {});
        }
        logFailure('revalidate-port-response', 'authority-changed', 409);
        return Response.json({ error: 'Pi web lifecycle no longer authorized' }, { status: 409 });
      }
      if (response.ok && this.monitoredGeneration === null) {
        // A port answer can establish survival even while the SDK running flag
        // is stale. Attach exit observation without delaying the response.
        void this.monitorExistingRuntime(true).catch(error => {
          this.logger.warn('Container monitor attachment unavailable', { error: toErrorMessage(error) });
        });
      }
      return response;
    } catch (error) {
      if (stop && response?.body) void response.body.cancel().catch(() => {});
      if (piWeb) logFailure(atPort ? 'dispatch-private-port' : 'check-port-authority', piWebTransportEvidence(error).cause, 503, error);
      else this.logger.warn('Existing container port unavailable', { error: toErrorMessage(error) });
      return unavailable(atPort ? 'container-port' : 'container-authority');
    }
  }

  /**
   * The private port hands back an unaccepted socket. Returning it directly
   * leaves nothing in this object listening, so it dies when the Durable
   * Object shuts down at an alarm boundary. Accept both ends here so the
   * object owns the relay (same pattern as the Containers SDK, not imported
   * because that path would start the container).
   */
  private relayWebSocket(containerResponse: Response, options: { terminalKeepalive: boolean }): Response {
    const containerWs = containerResponse.webSocket;
    if (!containerWs) return containerResponse;
    containerWs.accept();
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    server.accept();

    // Reserved codes cannot be sent. Keep the existing final-close policy
    // except for abnormal terminal upstream loss, handled below.
    const sendableCode = (code: number): number => (code === 1005 || code === 1006 ? 1000 : code);
    const closeQuietly = (socket: WebSocket, code: number, reason: string): void => {
      try {
        socket.close(code, reason);
      } catch {
        // Already closed by the other direction.
      }
    };
    const forward = async (target: WebSocket, data: string | ArrayBuffer | Blob): Promise<void> => {
      try {
        target.send(data instanceof Blob ? await data.arrayBuffer() : data);
      } catch {
        // Target closed mid-flight; its close event handles teardown.
      }
    };

    let keepalive: ReturnType<typeof setInterval> | undefined;
    const stopKeepalive = (): void => {
      if (keepalive === undefined) return;
      clearInterval(keepalive);
      keepalive = undefined;
    };
    if (options.terminalKeepalive) {
      // Pending work from the heartbeat keeps the object alive across alarm boundaries.
      keepalive = setInterval(() => {
        try {
          containerWs.send(JSON.stringify({ type: 'heartbeat' }));
        } catch {
          // Container end closed; its close event stops this timer.
        }
      }, TERMINAL_KEEPALIVE_MS);
    }

    const disconnect = () => {
      stopKeepalive();
      closeQuietly(server, 1000, 'session-shutdown');
      closeQuietly(containerWs, 1000, 'session-shutdown');
    };
    this.workspaceSockets.add(disconnect);
    const release = () => { stopKeepalive(); this.workspaceSockets.delete(disconnect); };

    containerWs.addEventListener('message', event => { void forward(server, event.data); });
    server.addEventListener('message', event => { void forward(containerWs, event.data); });
    containerWs.addEventListener('close', event => {
      // Terminal transport loss must remain retryable under the existing error
      // policy. IDE and client-originated close behavior stay unchanged.
      const code = options.terminalKeepalive && event.code === 1006 ? 1011 : sendableCode(event.code);
      closeQuietly(server, code, event.reason);
    });
    server.addEventListener('close', event => closeQuietly(containerWs, sendableCode(event.code), event.reason));
    containerWs.addEventListener('error', () => closeQuietly(server, 1011, 'container-socket-error'));
    server.addEventListener('error', () => closeQuietly(containerWs, 1011, 'client-socket-error'));
    for (const socket of [containerWs, server]) {
      socket.addEventListener('close', release);
      socket.addEventListener('error', release);
    }

    return new Response(null, { status: 101, webSocket: client, headers: containerResponse.headers });
  }

  /** Override fetch to handle internal routes via typed dispatch (CF-016). */
  override async fetch(request: Request): Promise<Response> {
    // Ordinary ingress cannot manufacture the separate admitted RPC context.
    if (request.headers.has('x-codeflare-operator-logging')) {
      const headers = new Headers(request.headers);
      headers.delete('x-codeflare-operator-logging');
      request = new Request(request, { headers });
    }
    // WebSocket responses cannot cross the DO RPC serialization boundary.
    // Stub.fetch has native WebSocket response transport; keep terminal and IDE
    // sockets on the same no-start private-port forwarding used for health probes.
    const pathname = new URL(request.url).pathname;
    if (isPiWebPath(pathname) || ((pathname === '/terminal' || pathname.startsWith('/api/vscode/')) &&
        request.headers.get('Upgrade')?.toLowerCase() === 'websocket')) {
      const forwarded = await this.forwardExisting(request);
      if (forwarded.webSocket && await this.workspaceFenced()) {
        forwarded.webSocket.accept();
        forwarded.webSocket.close(1000, 'session-shutdown');
        return new Response('Session is shutting down', { status: 409 });
      }
      return forwarded.webSocket ? this.relayWebSocket(forwarded, { terminalKeepalive: pathname === '/terminal' }) : forwarded;
    }
    if (pathname === '/_internal/setBucketName' && request.method === 'POST') {
      return this.configureSessionStart(request);
    }
    const internal = dispatchInternalRoute(this.host, request);
    if (internal) return internal;

    // Sync now and ordinary HTTP requests may reach the existing private port
    // but cannot enter the SDK's implicit start path. A false running hint at
    // this inner gate is retryable, not authoritative 4503.
    if (!this.ctx.container?.running) {
      if (request.headers.get('Upgrade')?.toLowerCase() === 'websocket') {
        const pair = new WebSocketPair();
        pair[1].accept();
        pair[1].close(1013, 'container-state-transient');
        return new Response(null, { status: 101, webSocket: pair[0] });
      }
      return new Response(JSON.stringify({ error: 'Container not running' }), {
        status: 503,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (!this._containerAuthToken) {
      return new Response(JSON.stringify({ error: 'Container authorization unavailable' }), {
        status: 503,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return this.forwardExisting(request);
  }

  /**
   * D1 is the shared lifecycle authority (REQ-SESSION-018). onStart projects
   * the current generation and arms metrics; onStop/onError are SDK observations
   * that may be synthetic or transient and cannot alone declare exit. The
   * low-level process monitor resolves on exit and confirms only its captured
   * generation. User Stop/Delete await destruction before confirming D1 stopped.
   * Idle/quota stop signals are not exit proof. Bounded transport recovery
   * preserves ownership if it cannot establish whether a process survived.
   */
  /** Called when the container starts successfully. */
  override async onStart(): Promise<void> {
    const launch = this.sessionStartInFlight;
    if (!launch) {
      await lifecycleOnStart(this.lifecycleHost, undefined, this._operatorContainerProfile !== undefined);
      await this.monitorExistingRuntime();
      return;
    }
    if (launch.cancellation.signal.aborted) return;
    const pin = { ownerKey: launch.bucket, sessionId: launch.sessionId, generation: launch.generation };
    try {
      await lifecycleOnStart(this.lifecycleHost, pin);
      await this.monitorExistingRuntime(false, pin);
      launch.startup.ready = true;
    } catch {
      // The SDK runs this hook inside blockConcurrencyWhile. Reject the RPC
      // after the hook returns, without resetting the DO and its pending Stop.
    }
  }

  /**
   * Wire outbound-HTTPS interception BEFORE the container boots.
   *
   * REQ-ENTERPRISE-004: `interceptOutboundHttps` must be registered before the
   * SDK calls `container.start()`, so the platform mounts the ephemeral
   * Cloudflare containers CA at `/etc/cloudflare/certs/` in time for
   * entrypoint.sh to install it into the trust store. Wiring it in `onStart()`
   * — which fires AFTER the container has booted and the entrypoint has already
   * run its CA-trust block — was too late: the entrypoint found no cert, skipped
   * trust, and every agent's intercepted-TLS handshake to api.openai.com then
   * failed with "Connection error" (the interceptor was never even reached).
   * The SDK also applies its own pre-start interception. Ordinary Start and the
   * separate Operator path both prepare interception before invoking the SDK.
   *
   * Which transports wire (and their guards) is data-driven: see the registry
   * in container-interception.ts. Enterprise mode registers its transports even
   * without Gateway configuration; affected requests then fail closed. The OAuth api.cloudflare.com
   * transport (REQ-AGENT-078) is a no-op unless this is a non-enterprise
   * "Connect to Cloudflare" session (detected by the injected OAuth placeholder).
   */
  override async startAndWaitForPorts(
    ...args: Parameters<Container<Env>['startAndWaitForPorts']>
  ): Promise<void> {
    if (this.sessionStartInFlight) throw new Error('Another session start is in progress');
    await this.prepareNativeStart();
    await super.startAndWaitForPorts(...args);
  }

  private async prepareNativeStart(hermesUpload?: HermesWriter): Promise<boolean> {
    await refreshMcpPortalConfiguration(this.host);
    this.updateEnvVars();
    this.hermesUpload = hermesUpload;
    return wireContainerInterception(this.interceptionHost);
  }

  private async configureSessionStart(request: Request): Promise<Response> {
    const conflict = () => Response.json({ error: 'Session configuration no longer authorized' }, { status: 412 });
    const value = request.headers.get('X-Codeflare-Start-Generation');
    if (value === null || !/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) return conflict();
    const body = await request.clone().json().catch(() => null) as {
      bucketName?: unknown; sessionId?: unknown; surface?: unknown; resolveGithubOAuthOnStart?: unknown;
      sessionWorkspace?: SessionWorkspace; tabConfig?: TabConfig[]; terminalMode?: TerminalMode;
    } | null;
    const { bucketName, sessionId } = body ?? {};
    const surface = PiSurfaceSchema.optional().safeParse(body?.surface);
    if (!surface.success) return Response.json({ error: 'Invalid Pi surface' }, { status: 400 });
    if (typeof bucketName !== 'string' || typeof sessionId !== 'string'
      || this.env.CONTAINER.idFromName(`${bucketName}-${sessionId}`).toString() !== this.ctx.id.toString()) return conflict();
    if (this.sessionConfigurationInFlight || this.sessionStartInFlight || this.sessionStopInFlight || this.sessionKillInFlight) return conflict();
    const completion = Promise.resolve().then(async () => {
      const repository = new D1SessionRepository(this.env.USAGE_DB);
      const current = await repository.getSession(bucketName, sessionId);
      if (!current || current.lifecycleGeneration !== Number(value) || current.terminationIntentId
        || current.lifecycleState === 'starting' || current.lifecycleState === 'stopping'
        || terminalFenced(current.shutdown) || (current.lifecycleState === 'stopped' && current.shutdown?.phase === 'queued')
        || this.sessionStopInFlight || this.sessionKillInFlight || this._operatorContainerProfile
        || (this._bucketName && this._bucketName !== bucketName) || (this._sessionId && this._sessionId !== sessionId)) return conflict();
      if (surface.data && (current.boundaryActivityId || this._operatorPolicy || !isPiWebEligible(current)
        || !body?.tabConfig || !isPiWebEligible({
          agentType: current.agentType, workspace: body.sessionWorkspace, tabConfig: body.tabConfig, terminalMode: body.terminalMode,
        }))) {
        return conflict();
      }
      if (current.lifecycleState === 'stopped') {
        if (this.ctx.container?.running) return conflict();
      } else if (!this._bucketName || await this.ctx.storage.get<number>('lifecycleGeneration') !== current.lifecycleGeneration) {
        return conflict();
      }
      if (this.sessionStopInFlight || this.sessionKillInFlight) return conflict();
      // A fresh native start wires every hostname before the catch-all. Do not install it during configuration.
      const response = await dispatchInternalRoute(this.host, request, current.lifecycleState !== 'stopped')!;
      if (current.lifecycleState !== 'stopped' || (response.status !== 200 && response.status !== 409)) return response;
      if (this._bucketName !== bucketName || this._sessionId !== sessionId) return conflict();
      // Keep configuration and the claim under the same reservation. A second
      // request for the previous generation cannot overwrite the winner's config.
      await this.ctx.storage.put(SESSION_LAUNCH_GENERATION_KEY, current.lifecycleGeneration + 1);
      if (this.sessionStopInFlight || this.sessionKillInFlight) return conflict();
      const piLaunch = isPiWebEligible(current) ? (surface.data ? 'saved' : 'terminal') : undefined;
      const claimed = await repository.start(bucketName, sessionId, new Date().toISOString(), current.lifecycleGeneration, current.shutdown, piLaunch);
      if (!claimed) return conflict();
      // Own the launch before acknowledgement. It waits for this configuration
      // reservation to settle, but does not depend on its RPC caller returning.
      void this.launchSession({ bucket: bucketName, sessionId, generation: claimed.lifecycleGeneration }, {
        surface: surface.data && claimed.effectivePiSurface, mergedSnapshot: claimed.mergedSnapshotId,
        resolveGithubOAuthOnStart: body?.resolveGithubOAuthOnStart === true && !isEnterpriseMode(this.env),
      }).catch(() => {
        this.logger.warn('Session start not confirmed', { sessionId, lifecycleGeneration: claimed.lifecycleGeneration });
      });
      const headers = new Headers(response.headers);
      headers.set('X-Codeflare-Start-Claim', String(claimed.lifecycleGeneration));
      return new Response(response.body, { status: response.status, headers });
    }).finally(() => { this.sessionConfigurationInFlight = undefined; });
    this.sessionConfigurationInFlight = completion;
    this.ctx.waitUntil(completion);
    return completion;
  }

  /** Join the DO-owned Start; an RPC arriving after completion cannot re-dispatch it. */
  async startSession(input: SessionStopRequest): Promise<void> {
    const { bucket, sessionId, generation } = input;
    const launch = this.sessionStartInFlight;
    if (launch?.bucket === bucket && launch.sessionId === sessionId && launch.generation === generation) {
      return launch.completion;
    }
    const current = await new D1SessionRepository(this.env.USAGE_DB).getSession(bucket, sessionId);
    if (this._bucketName !== bucket || this._sessionId !== sessionId
      || current?.lifecycleGeneration !== generation || current.lifecycleState !== 'running' || current.terminationIntentId) {
      throw new Error('Session start not confirmed');
    }
  }

  private async launchSession(input: SessionStopRequest, {
    surface, mergedSnapshot, retry, resolveGithubOAuthOnStart,
  }: {
    surface?: PiSurface;
    mergedSnapshot?: string;
    resolveGithubOAuthOnStart?: boolean;
    retry?: { snapshotId?: string; sourceGeneration: number; beforeStart(): Promise<void> };
  }): Promise<void> {
    const { bucket, sessionId, generation } = input;
    if (this.env.CONTAINER.idFromName(`${bucket}-${sessionId}`).toString() !== this.ctx.id.toString()) {
      throw new Error('Session start address mismatch');
    }
    if (this.sessionStartInFlight) throw new Error('Session lifecycle operation is in progress');
    const cancellation = new AbortController();
    const startup = { ready: false };
    const epoch = this._teardownEpoch;
    const repository = new D1SessionRepository(this.env.USAGE_DB);
    const stillAdmitted = async () => {
      const session = await repository.getSession(bucket, sessionId);
      if (cancellation.signal.aborted || this._teardownEpoch !== epoch
          || this._bucketName !== bucket || this._sessionId !== sessionId
          || session?.lifecycleGeneration !== generation || session.lifecycleState !== 'starting'
          || session.terminationIntentId) throw new Error('Session start superseded');
    };
    const configure = this.sessionConfigurationInFlight;
    const completion = Promise.resolve().then(async () => {
      await configure;
      await stillAdmitted();
      const githubGrant = resolveGithubOAuthOnStart ? await raceAbort(cancellation.signal, () => {
        const renewal = resolveGithubToken(this.env, bucket, { expiringOAuthOnly: true, signal: cancellation.signal }).catch(() => {
          this.logger.warn('GitHub credential unavailable at startup');
          return null;
        });
        // Stop may end this launch's wait, but a consumed refresh token still
        // needs its replacement persisted under the existing grant guard.
        this.ctx.waitUntil(renewal);
        return renewal;
      }) : null;
      if (resolveGithubOAuthOnStart) cancellation.signal.throwIfAborted();
      const upload = !retry && this._sessionMode === 'advanced' ? { sessionId, generation } : undefined;
      const uploadReady = await this.prepareNativeStart(upload);
      if (retry) {
        await this.ctx.storage.put({ [HERMES_DIRECT_GENERATION_KEY]: generation, [HERMES_RETRY_GENERATION_KEY]: generation });
        this.hermesDirectGeneration = generation;
        this.envVars = { ...this.envVars, CODEFLARE_HERMES_CONSOLIDATION: 'active',
          ...(retry.snapshotId && { CODEFLARE_HERMES_RETRY_SNAPSHOT: retry.snapshotId }),
          CODEFLARE_HERMES_GENERATION: String(generation),
          CODEFLARE_HERMES_RETRY_SOURCE_GENERATION: String(retry.sourceGeneration) };
      } else if (this._sessionMode === 'advanced') {
        const budget = CONTAINER_POLL_BUDGET_MS;
        const deadline = Date.now() + budget;
        let hadDirectLayout = false;
        const disposition = uploadReady ? await raceBudget((async () => {
          hadDirectLayout = (await this.ctx.storage.get<boolean>(HERMES_DIRECT_LAYOUT_KEY)) === true;
          return getBucketOwnerStub(this.env, bucket).admitHermesStore(bucket, { sessionId, generation },
            this._remoteCurationActive, deadline, hadDirectLayout);
        })(), budget).catch(() => null) : null;
        const direct = disposition === 'new' || disposition === 'existing';
        let preBaselineStore = false;
        if (direct) {
          if (disposition === 'existing' && hadDirectLayout && !isEnterpriseMode(this.env) && !mergedSnapshot) {
            const established = await this.ctx.storage.get<boolean>(HERMES_PRE_BASELINE_STORE_KEY);
            // Before this rollout, only Enterprise recorded direct writer generations.
            preBaselineStore = established ?? (await this.ctx.storage.get<number>(HERMES_WRITER_GENERATION_KEY) === undefined);
          }
          await this.ctx.storage.put({ [HERMES_DIRECT_LAYOUT_KEY]: true, [HERMES_DIRECT_GENERATION_KEY]: generation,
            [HERMES_WRITER_GENERATION_KEY]: generation, [HERMES_PRE_BASELINE_STORE_KEY]: preBaselineStore });
          this.hermesDirectGeneration = generation;
        }
        this.envVars = { ...this.envVars, CODEFLARE_HERMES_PERSISTENCE: disposition ?? 'deferred',
          CODEFLARE_HERMES_GENERATION: String(generation),
          CODEFLARE_HERMES_CONSOLIDATION: 'active',
          ...(preBaselineStore ? { CODEFLARE_HERMES_PRE_BASELINE_STORE: '1' } : {}),
          ...(direct ? { CODEFLARE_HERMES_UPLOAD_ENDPOINT: `https://${HERMES_UPLOAD_HOST}` } : {}),
          ...(disposition === 'existing' && mergedSnapshot && snapshotPattern.test(mergedSnapshot)
            ? { CODEFLARE_HERMES_MERGED_SNAPSHOT: mergedSnapshot } : {}),
        };
      }
      await stillAdmitted();
      if (retry) {
        await retry.beforeStart();
        cancellation.signal.throwIfAborted();
        if (this._teardownEpoch !== epoch) throw new Error('Session start superseded');
      }
      if (this.ctx.container?.running) throw new Error('Unexpected existing session process');
      if (surface) {
        this.envVars = { ...this.envVars, CODEFLARE_PI_SURFACE: surface, CODEFLARE_PI_GENERATION: String(generation) };
      }
      const connection = githubGrant !== GITHUB_REFRESH_UNAVAILABLE ? githubGrant?.connection : undefined;
      const startOptions = resolveGithubOAuthOnStart ? (() => {
        const envVars = { ...this.envVars };
        delete envVars.GH_TOKEN;
        if (connection?.expiresAt === undefined || connection.expiresAt <= Date.now()) return { envVars };
        return {
          envVars: { ...envVars, GH_TOKEN: connection.accessToken,
            CODEFLARE_GITHUB_OAUTH_EXPIRES_AT_MS: String(connection.expiresAt) },
          entrypoint: githubOAuthEntrypoint,
        };
      })() : undefined;
      await super.startAndWaitForPorts({ startOptions, cancellationOptions: { abort: cancellation.signal } });
      if (cancellation.signal.aborted || !startup.ready) throw new Error('Session start not confirmed');
    }).finally(() => { this.sessionStartInFlight = undefined; });
    this.sessionStartInFlight = { ...input, cancellation, startup, completion };
    this.ctx.waitUntil(completion);
    await completion;
  }

  private async quiesceSessionStart(): Promise<void> {
    const launch = this.sessionStartInFlight;
    const configure = this.sessionConfigurationInFlight;
    if (!launch && !configure) return;
    launch?.cancellation.abort();
    // SDK 0.3.7 can already be past a cancellation check before native launch.
    // Wait for any outstanding launch or configuration before destroying.
    const settled = await raceBudget(Promise.allSettled([launch?.completion, configure]), CONTAINER_POLL_BUDGET_MS);
    if (!settled) throw new Error('Session start has not settled; retry termination');
  }

  async collectMetrics(delivered?: MetricsPin): Promise<void> {
    const epoch = this._teardownEpoch;
    const runtime = this.ctx.container;
    // Exit-only retries cannot require an operational identity or runtime: Stop
    // deliberately cleared them before dispatching native destruction.
    const evidence = await this.ctx.storage.get<ExitEvidence>(container.EXIT_OBSERVED_KEY);
    if (this._teardownEpoch !== epoch || this.ctx.container !== runtime) return;
    if (evidence?.terminationIntentId !== undefined && (!delivered || (delivered.ownerKey === evidence.owner
        && delivered.sessionId === evidence.session && delivered.generation === evidence.generation))) {
      if (await this.reconcileObservedExit(delivered, () => this._teardownEpoch === epoch, true)) return;
    }
    // Capture generation, native runtime and local teardown epoch before any
    // asynchronous monitor/host observation. A scheduled payload can only join
    // that exact assignment, never the latest generation returned by D1.
    const execution = await captureMetricsExecution(this.ctx, delivered,
      () => this._teardownEpoch === epoch && this.ctx.container === runtime);
    if (!execution || !execution.isCurrent()) return;
    const pin = { ownerKey: execution.ownerKey, sessionId: execution.sessionId, generation: execution.generation };
    // This public call owns its rejection; future callbacks/restoration use waitUntil instead.
    if (await this.reconcileObservedExit(pin, execution.isCurrent, true)) return;
    if (!execution.isCurrent()) return;
    // The metrics observation already probes SDK-false runtimes directly; a
    // second pre-probe here would spend two host budgets on every failure tick.
    if (execution.runtime.running) {
      try { await this.monitorExistingRuntime(false, pin); } catch {
        this.logger.warn('Container monitor attachment unavailable', { sessionId: pin.sessionId,
          lifecycleGeneration: pin.generation, incidentId: null, errorClass: 'monitor_attachment_failed' });
      }
    }
    const stop = { bucket: pin.ownerKey, sessionId: pin.sessionId, generation: pin.generation };
    const hermesEligible = await this.canQueueHermesShutdown(stop);
    await lifecycleCollectMetrics(this.lifecycleHost, pin, { ...execution,
      ...(hermesEligible && { queueIdleStop: () => getBucketStorageOwner(this.env, stop.bucket)
        .enqueueHermesShutdown({ ...stop, delete: false, idle: true }) }),
      onHostResponse: () => this.monitorExistingRuntime(true, pin) });
  }

  /**
   * Override destroy to drain a final R2 bisync while the container is still
   * running, BEFORE signalling stop (REQ-SESSION-011); the entrypoint trap is
   * only a best-effort backstop. See container-lifecycle.ts destroy() for the
   * full rationale.
   */
  override async destroy(): Promise<void> {
    await this.destroyWithContext();
  }

  private async destroyWithContext(context?: LifecycleLogContext, onNativeExit?: () => Promise<void>,
    finalSave: PriorFinalSave = false, finalEventsAttempted = false,
    beforeNativeStop?: (authToken: string) => Promise<void>): Promise<void> {
    if (this.sessionKillInFlight) {
      await this.sessionKillInFlight.completion;
      return;
    }
    await lifecycleDestroy(this.lifecycleHost, context, onNativeExit,
      (this.sessionStartInFlight || this.sessionConfigurationInFlight) ? () => this.quiesceSessionStart() : undefined,
      finalSave, finalEventsAttempted, beforeNativeStop);
  }

  async canQueueHermesShutdown(input: SessionStopRequest): Promise<boolean> {
    return !this._operatorPolicy && !this._operatorContainerProfile
      && this._bucketName === input.bucket && this._sessionId === input.sessionId
      && this.hermesDirectGeneration === input.generation;
  }

  async saveAndMergeHermes(input: SessionStopRequest, intent: string, saveRetryAt: number, recover?: true): Promise<void> {
    this.requireShutdownSession(input);
    if (this.hermesAttempt || this.sessionKillInFlight) throw new Error('Another session shutdown is in progress');
    const { bucket, sessionId, generation } = input;
    const repository = new D1SessionRepository(this.env.USAGE_DB);
    const abort = new AbortController();
    this.hermesAttempt = { generation, abort };
    let observedFailure: Pick<SessionShutdown, 'mergeDiagnostic' | 'mergeFailure'> | undefined;
    let finalSaveOutcome: boolean | undefined;
    let confirmedSnapshot: string | undefined;
    let snapshotDiagnostic: 'snapshot-read:deadline' | 'snapshot-read:failed' | undefined;
    const savePhase = recover ? 'recovering-save' : 'saving';
    const assertCurrent = async (phase: typeof savePhase | 'consolidating') => {
      const row = await repository.getSession(bucket, sessionId);
      abort.signal.throwIfAborted();
      if (!row || row.lifecycleGeneration !== generation || row.lifecycleState !== 'running' || row.terminationIntentId
        || row.shutdown?.intent !== intent || row.shutdown.phase !== phase
        || (phase === savePhase && row.shutdown.deadline !== saveRetryAt)
        || this.sessionKillInFlight || this.sessionStopInFlight) throw new Error('Hermes shutdown superseded');
      return row;
    };
    try {
      await assertCurrent(savePhase);
      if (!await this.canQueueHermesShutdown(input)) throw new Error('Hermes shutdown is not eligible');
      for (const disconnect of this.workspaceSockets) disconnect();
      this.workspaceSockets.clear();
      await this.quiesceSessionStart();
      const saving = await assertCurrent(savePhase);
      if (!saving.shutdown?.finalEventsAttempted) {
        // REQ-SESSION-032: one independently bounded final notification
        // attempt precedes final-save dispatch under the shared deadline.
        await raceAbort(abort.signal, () => drainAgentEventsBeforeStop(
          this as unknown as MetricsState, this.ctx, this.env, CONTAINER_POLL_BUDGET_MS,
        ));
        if (!await transitionShutdown(repository, input, intent, savePhase, job => ({
          ...job, finalEventsAttempted: true,
        }))) throw new Error('Hermes shutdown superseded');
      }
      await mergeAfterFinalSave({
        signal: abort.signal,
        finalSyncBudgetMs: recover ? 0 : saveRetryAt - SAVE_READBACK_WINDOW_MS - Date.now(),
        assertCurrent: async () => { await assertCurrent(savePhase); },
        forwardExisting: async request => {
          const response = await raceAbort(request.signal, () => this.#forwardPrivatePort(request));
          // The save and its acknowledgement share the same bounded lifetime.
          const receipt = await readBoundedResponse(response, 4096, 'Final save acknowledgement', request.signal);
          return new Response(receipt, { status: response.status, headers: response.headers });
        },
        readSavedSnapshot: async signal => {
          const lookup = await this.#readDurableHermesSnapshot(signal);
          snapshotDiagnostic = lookup.diagnostic;
          return lookup.snapshotId ?? undefined;
        },
        startupDisabled: async disabledGeneration => {
          if (disabledGeneration !== generation) throw new Error('Hermes startup outcome is stale');
          await assertCurrent(savePhase);
          if (!await transitionShutdown(repository, input, intent, savePhase, job => ({
            ...job, phase: 'finishing', deadline: undefined, hermesDisabledAtStartup: true,
          }))) throw new Error('Hermes shutdown superseded');
        },
        merge: async ({ deadline, signal, snapshotId, legacyBaselineAbsent, finalSaveConfirmed }) => {
          finalSaveOutcome = finalSaveConfirmed;
          if (!finalSaveConfirmed) this.logger.warn('Hermes final save unconfirmed; using best-effort shutdown',
            { sessionId, generation, intent, hasSnapshot: !!snapshotId });
          confirmedSnapshot = snapshotId;
          const pending = () => transitionShutdown(repository, input, intent, savePhase, job => ({
            ...job, phase: 'finishing-pending', snapshotId, deadline: undefined, finalSaveConfirmed, mergeFailure: 'no-snapshot', mergeDiagnostic: snapshotDiagnostic ?? 'snapshot-read:unconfirmed',
          }));
          if (!snapshotId && legacyBaselineAbsent === generation && !isEnterpriseMode(this.env)
              && await this.ctx.storage.get<boolean>(HERMES_PRE_BASELINE_STORE_KEY) === true) {
            await transitionShutdown(repository, input, intent, savePhase, job => ({ ...job, phase: 'finishing', deadline: undefined, finalSaveConfirmed }));
            return;
          }
          if (!snapshotId || !snapshotPattern.test(snapshotId)) {
            this.logger.warn('Hermes final save has no confirmed snapshot', { sessionId, generation, intent });
            await pending();
            return;
          }
          await assertCurrent(savePhase);
          if (!isEnterpriseMode(this.env) && await this.ctx.storage.get<boolean>(HERMES_PRE_BASELINE_STORE_KEY) === true) {
            await this.ctx.storage.put(HERMES_PRE_BASELINE_STORE_KEY, false);
          }
          signal.throwIfAborted();
          if (!await transitionShutdown(repository, input, intent, savePhase, job => ({
            ...job, phase: 'consolidating', snapshotId, deadline, finalSaveConfirmed,
          }))) throw new Error('Hermes shutdown superseded');
          const row = await assertCurrent('consolidating');
          const outcome = await this.#runHermesMerge(row, snapshotId, deadline, signal, abort.signal);
          if (outcome.phase === 'finishing-pending') observedFailure = outcome;
          await transitionShutdown(repository, input, intent, 'consolidating', job => ({ ...job, ...outcome }));
        },
      });
    } catch {
      if (!abort.signal.aborted) {
        this.logger.warn('Hermes shutdown did not settle normally; preserving saved state', { sessionId, generation });
        if (finalSaveOutcome !== undefined) {
          if (!await transitionShutdown(repository, input, intent, 'consolidating', job => ({
            ...job, phase: 'finishing-pending', mergeDiagnostic: observedFailure?.mergeDiagnostic ?? 'merge-coordination:failed',
            mergeFailure: observedFailure?.mergeFailure ?? job.mergeFailure,
          }))) await transitionShutdown(repository, input, intent, savePhase, job => ({
            ...job, phase: 'finishing-pending', snapshotId: confirmedSnapshot, finalSaveConfirmed: finalSaveOutcome, mergeDiagnostic: 'merge-coordination:failed',
          }));
        } else {
          await transitionShutdown(repository, input, intent, savePhase, job => recover
            ? { ...job, phase: 'finishing-pending', finalSaveConfirmed: false, mergeFailure: 'no-snapshot', mergeDiagnostic: 'snapshot-read:failed' }
            : { ...job, phase: 'save-failed', deadline: undefined });
        }
      }
    } finally {
      this.hermesAttempt = undefined;
    }
  }

  async retrySavedHermes(input: SessionStopRequest, intent: string): Promise<void> {
    this.requireShutdownSession(input);
    const { bucket, sessionId, generation } = input;
    const repository = new D1SessionRepository(this.env.USAGE_DB);
    const row = await repository.getSession(bucket, sessionId);
    const job = row?.shutdown;
    if (!row || row.lifecycleState !== 'stopped' || row.lifecycleGeneration !== generation || job?.intent !== intent
      || job.phase !== 'queued' || job.sourceGeneration === undefined) return;
    const { sourceGeneration } = job;
    let snapshotId = snapshotPattern.test(job.snapshotId ?? '') ? job.snapshotId : undefined;
    const deadline = Date.now() + HERMES_MERGE_BUDGET_MS;
    const abort = new AbortController();
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(HERMES_MERGE_BUDGET_MS)]);
    let snapshotUnavailable = false;
    const checkSnapshot = async (checkSignal = signal) => {
      const retained = await raceAbort(checkSignal, () => getBucketOwnerStub(this.env, bucket).hermesStoreRetained(bucket, sessionId));
      snapshotUnavailable = !retained;
      return retained;
    };
    const checkAfterFailure = async () => {
      if (snapshotUnavailable || abort.signal.aborted) return;
      const checkSignal = AbortSignal.any([abort.signal, AbortSignal.timeout(CONTAINER_POLL_BUDGET_MS)]);
      // A failed lookup does not establish eviction; the merge deadline is not the status lookup's budget.
      await checkSnapshot(checkSignal).catch(() => {});
    };
    const failBeforeStart = (stage: 'admission' | 'storage-authority' | 'snapshot-retention' | 'startup' | 'unconfirmed-checkpoint') => {
      const mergeDiagnostic = `retry-${stage}:${signal.aborted ? 'deadline' : 'failed'}`;
      this.logger.warn('Hermes retry did not reach merge', { sessionId, generation, intent, mergeDiagnostic });
      return transitionShutdown(repository, input, intent, 'queued', current => ({
        ...current, phase: 'memory-not-merged', mergeDiagnostic, ...(snapshotUnavailable ? { snapshotUnavailable: true } : {}),
      }));
    };
    // Hashing independently copied objects cannot establish that an
    // unpinned checkpoint completed before this generation exited.
    if (!hasConfirmedRetrySnapshot(job)) {
      await failBeforeStart('unconfirmed-checkpoint');
      return;
    }
    let active: SessionStopRequest | undefined;
    let observedFailure: { mergeDiagnostic?: string; mergeFailure?: SessionShutdown['mergeFailure'] } | undefined;
    let snapshotDiagnostic: 'snapshot-read:deadline' | 'snapshot-read:failed' | undefined;
    let stage: 'storage-authority' | 'snapshot-retention' | 'startup' | 'snapshot-read' | 'merge-coordination' = 'storage-authority';
    try {
      const email = this._userEmail;
      if (!email || this._operatorPolicy || this._operatorContainerProfile || this.ctx.container?.running
        || this.hermesAttempt || this.sessionConfigurationInFlight || this.sessionStartInFlight || this.sessionKillInFlight) {
        await failBeforeStart('admission');
        return;
      }
      const [regime, r2, credentials, release, preferences, strict] = await raceAbort(signal, () => Promise.all([
        getRegimeState(this.env, bucket), getR2Config(this.env),
        getOrImportKey(this.env).then(key => readCachedScopedR2Token(this.env.KV, email, bucket, key)),
        getCachedActiveManagedRelease(this.env), this.env.KV.get<UserPreferences>(getPreferencesKey(bucket), 'json'),
        hasStrictGatewayEgress(this.env),
      ]));
      const strictEgress = strict || this._strictEgress;
      const resourcePolicy = release?.resourcePolicy ?? 'mutable';
      const applied = preferences?.managedEnvironmentApplied;
      const pathsDigest = applied?.managedPathsDigest;
      if (!credentials || regime.status !== 'ready' || (regime.regime === 'sse-c' && (!this.env.ENCRYPTION_KEY
        || regime.keyMd5 && computeKeyMd5(this.env.ENCRYPTION_KEY) !== regime.keyMd5))
        || (resourcePolicy !== 'mutable' && (!strictEgress || !this.env.EGRESS
          || applied?.digest !== release?.digest || !/^[0-9a-f]{64}$/.test(pathsDigest ?? '')))) {
        await failBeforeStart('storage-authority');
        return;
      }
      stage = 'snapshot-retention';
      if (!await checkSnapshot()) {
        await failBeforeStart('snapshot-retention');
        return;
      }
      stage = 'startup';
      await this.ctx.storage.put(SESSION_LAUNCH_GENERATION_KEY, generation + 1);
      const claimed = await repository.beginShutdownRetry(row, { ...job, phase: 'consolidating', deadline });
      if (!claimed) return;
      active = { bucket, sessionId, generation: claimed.lifecycleGeneration };
      this.hermesAttempt = { generation: active.generation, abort };
      const current = await getRegimeState(this.env, bucket);
      if (current.status !== 'ready' || current.generation !== regime.generation || current.regime !== regime.regime) {
        throw new Error('Hermes storage regime changed');
      }
      signal.throwIfAborted();
      this._strictEgress = strictEgress;
      if (strictEgress) this.enableInternet = false;
      await this.setBucketName(bucket, {
        sessionId, r2AccessKeyId: credentials.accessKeyId, r2SecretAccessKey: credentials.secretAccessKey,
        r2AccountId: r2.accountId, r2Endpoint: r2.endpoint, sessionMode: 'advanced', workspaceSyncEnabled: false,
        terminalMode: claimed.terminalMode,
        r2SseDisabled: regime.regime === 'plain', encryptionKey: this.env.ENCRYPTION_KEY,
        remoteCurationActive: !!release, remoteCurationReleaseDigest: release?.digest,
        managedResourcePolicy: resourcePolicy, managedResourcePathsDigest: resourcePolicy === 'mutable' ? undefined : pathsDigest,
      });
      signal.throwIfAborted();
      const currentAttempt = active;
      await raceAbort(signal, () => this.launchSession(currentAttempt, { retry: {
        snapshotId, sourceGeneration,
        beforeStart: async () => { if (!await checkSnapshot()) throw new Error('Hermes snapshot unavailable'); },
      } }));
      const running = await repository.getSession(bucket, sessionId);
      signal.throwIfAborted();
      if (!running || running.lifecycleGeneration !== active.generation || running.lifecycleState !== 'running'
        || running.shutdown?.intent !== intent || running.shutdown.phase !== 'consolidating') throw new Error('Hermes retry superseded');
      if (!snapshotId) {
        stage = 'snapshot-read';
        const { snapshotId: saved, diagnostic } = await this.#readDurableHermesSnapshot(signal);
        snapshotDiagnostic = diagnostic;
        if (saved === null) throw new Error('No saved Hermes snapshot');
        snapshotId = saved;
        if (!await transitionShutdown(repository, active, intent, 'consolidating', current => ({
          ...current, snapshotId: saved,
        }))) throw new Error('Hermes retry superseded');
      }
      stage = 'merge-coordination';
      const outcome = await this.#runHermesMerge(running, snapshotId, deadline, signal, abort.signal);
      if (outcome.phase === 'finishing-pending') {
        observedFailure = outcome;
        if (!await transitionShutdown(repository, active, intent, 'consolidating', current => ({
          ...current, mergeDiagnostic: outcome.mergeDiagnostic, mergeFailure: outcome.mergeFailure,
        }))) return;
        await checkAfterFailure();
      }
      abort.signal.throwIfAborted();
      await transitionShutdown(repository, active, intent, 'consolidating', state => ({
        ...state, ...outcome, ...(snapshotUnavailable ? { snapshotUnavailable: true } : {}),
      }));
    } catch {
      if (!active) await failBeforeStart(stage === 'storage-authority' || stage === 'snapshot-retention' ? stage : 'startup');
      else if (!abort.signal.aborted) {
        const mergeDiagnostic = observedFailure?.mergeDiagnostic ?? snapshotDiagnostic ?? `retry-${stage}:${signal.aborted ? 'deadline' : 'failed'}`;
        if (!await transitionShutdown(repository, active, intent, 'consolidating', current => ({
          ...current, mergeDiagnostic: current.mergeDiagnostic ?? mergeDiagnostic,
          mergeFailure: current.mergeFailure ?? observedFailure?.mergeFailure,
        }))) return;
        this.logger.warn('Hermes retry stopped before a verified merge', { sessionId, generation: active.generation, intent, mergeDiagnostic });
        await checkAfterFailure();
        if (abort.signal.aborted) return;
        await transitionShutdown(repository, active, intent, 'consolidating', current => ({
          ...current, phase: 'finishing-pending', mergeDiagnostic: current.mergeDiagnostic ?? mergeDiagnostic, ...(snapshotUnavailable ? { snapshotUnavailable: true } : {}),
        }));
      }
    } finally {
      if (this.hermesAttempt?.abort === abort) this.hermesAttempt = undefined;
    }
  }

  async #readDurableHermesSnapshot(signal: AbortSignal): Promise<{
    snapshotId: string | null; diagnostic?: 'snapshot-read:deadline' | 'snapshot-read:failed';
  }> {
    const lookup = AbortSignal.any([signal, AbortSignal.timeout(22_000)]);
    return raceAbort(lookup, async () => {
      const response = await this.#forwardPrivatePort(new Request('http://localhost/internal/hermes-saved-snapshot', {
        method: 'POST', signal: lookup,
      }));
      if (!response.ok) throw new Error('Saved Hermes snapshot lookup failed');
      const result = JSON.parse(new TextDecoder().decode(await readBoundedResponse(response, 4096,
        'Saved Hermes snapshot', lookup))) as { snapshotId?: unknown } | null;
      if (result?.snapshotId === null) return { snapshotId: null };
      if (typeof result?.snapshotId === 'string' && snapshotPattern.test(result.snapshotId)) return { snapshotId: result.snapshotId };
      throw new Error('Invalid saved Hermes snapshot acknowledgement');
    }).catch(() => ({ snapshotId: null, diagnostic: lookup.aborted ? 'snapshot-read:deadline' : 'snapshot-read:failed' } as const));
  }

  async #runHermesMerge(row: D1Session, snapshotId: string, deadline: number, signal: AbortSignal,
    cancel: AbortSignal) {
    const email = this._userEmail;
    const failed = (mergeDiagnostic: string) => {
      this.logger.warn('Hermes merge did not complete', { sessionId: row.sessionId, generation: row.lifecycleGeneration,
        intent: row.shutdown?.intent, mergeDiagnostic });
      return { phase: 'finishing-pending' as const, mergeDiagnostic, mergeFailure: undefined };
    };
    cancel.throwIfAborted();
    if (!email) return failed('merge-authority:failed');
    const authority = await raceAbort(signal, async () => {
      const { groups, generation } = await getOrdinarySessionAuthority(this.interceptionHost,
        { bucket: row.ownerKey, sessionId: row.sessionId, email });
      if (generation !== row.lifecycleGeneration) throw new Error('Hermes owner generation changed');
      const config = isEnterpriseMode(this.env) ? await loadEnterpriseRouteConfig(this.env, groups, true) : undefined;
      return { config };
    }).catch(() => undefined);
    cancel.throwIfAborted();
    if (!authority) return failed(signal.aborted ? 'merge-authority:deadline' : 'merge-authority:failed');
    const { config } = authority;
    const allowPersonalPiProviders = !config || config.allowPersonalPiProviders === true;
    const model = config?.defaultRoute;
    const gateway = config && model ? { model, reasoning: config.defaultReasoning || undefined,
      contextWindow: config.routeContextWindows[model] ?? DEFAULT_ROUTE_CONTEXT_WINDOW,
      reasoningLevels: config.routeReasoningLevels[model] } : undefined;
    // The Host verifies the saved delta even without a model. Only a nonempty
    // change needs authorized inference.
    const remaining = deadline - Date.now();
    if (signal.aborted || remaining <= 0) return failed('merge-coordination:deadline');
    // Write deadline remains in Host; the extra window is readback only.
    const observation = AbortSignal.any([cancel, AbortSignal.timeout(remaining + MERGE_READBACK_WINDOW_MS)]);
    const body = JSON.stringify({ intent: row.shutdown?.intent, snapshotId, deadline, allowPersonalPiProviders, gateway });
    let dispatched = false;
    const preDispatch = new AbortController();
    const abortPreDispatch = () => { if (!dispatched) preDispatch.abort(signal.reason); };
    signal.addEventListener('abort', abortPreDispatch, { once: true });
    if (signal.aborted) abortPreDispatch();
    const requestSignal = AbortSignal.any([observation, preDispatch.signal]);
    const result = await raceAbort(requestSignal, async () => {
      const response = await this.#forwardPrivatePort(new Request('http://localhost/internal/hermes-merge', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: requestSignal, body,
      }), undefined, undefined, () => {
        signal.throwIfAborted();
        if (Date.now() >= deadline) throw new DOMException('Merge dispatch deadline expired', 'TimeoutError');
        dispatched = true;
      });
      if (!response.ok) {
        this.logger.warn('Hermes merge acknowledgement rejected', { sessionId: row.sessionId, generation: row.lifecycleGeneration, intent: row.shutdown?.intent, status: response.status });
        return undefined;
      }
      return JSON.parse(new TextDecoder().decode(await readBoundedResponse(
        response, 4096, 'Hermes merge acknowledgement', observation,
      ))) as { status?: unknown; receipt?: unknown; diagnostic?: unknown } | null;
    }).catch(() => undefined).finally(() => signal.removeEventListener('abort', abortPreDispatch));
    cancel.throwIfAborted();
    if (!result) return failed(`${dispatched ? 'merge-acknowledgement' : 'merge-coordination'}:${(dispatched ? observation.aborted : signal.aborted || Date.now() >= deadline) ? 'deadline' : 'failed'}`);
    const mergeVerified = result?.status === 'merged' && verifiedHermesMerge(result.receipt, row, snapshotId);
    const phase = mergeVerified || (result?.status === 'skipped' && !signal.aborted && Date.now() < deadline) ? 'finishing' : 'finishing-pending';
    let mergeDiagnostic: string | undefined;
    if (phase === 'finishing-pending') {
      const diagnostic = result?.diagnostic;
      const stageCode = typeof diagnostic === 'string' && (
        /^(?:snapshot-read|delta-validation|master-read|inference(?:-edit|-repair|-verify|-recheck)?|candidate-validation|master-write|master-readback|profile-read):(?:failed|deadline|canceled|baseline-missing|default-model)$/.test(diagnostic)
        || /^inference(?:-edit|-repair|-verify|-recheck)?:(?:setup-failed|transport|auth-rejected|rate-limited|upstream-unavailable|request-rejected|request-failed|response-invalid|empty-response|output-truncated|unexpected-tool-call|verdict-(?:json-invalid|not-object|file-invalid|issue-list-invalid|issue-invalid|index-out-of-range|issue-duplicate|unresolved))$/.test(diagnostic)
      ) ? diagnostic : undefined;
      mergeDiagnostic = result.status === 'pending'
        ? stageCode ?? 'host-merge:unclassified' : 'merge-acknowledgement:unverified';
      this.logger.warn('Hermes merge was not verified', { sessionId: row.sessionId, generation: row.lifecycleGeneration,
        intent: row.shutdown?.intent, reason: result.status === 'pending' ? 'host-pending' : 'invalid-receipt', stageCode, mergeDiagnostic });
    }
    const mergeFailure = result?.status === 'pending' && result.diagnostic === 'inference:default-model' ? 'default-model' as const : undefined;
    return { phase, mergeFailure, mergeDiagnostic, ...(mergeVerified ? { mergeVerified: true as const } : {}) } as const;
  }

  private requireShutdownSession(input: SessionStopRequest): void {
    if (this.env.CONTAINER.idFromName(getContainerId(input.bucket, input.sessionId)).toString() !== this.ctx.id.toString()) {
      throw new Error('Hermes shutdown session address mismatch');
    }
  }

  async finishHermesShutdown(input: SessionStopRequest, intent: string): Promise<void> {
    this.requireShutdownSession(input);
    const row = await new D1SessionRepository(this.env.USAGE_DB).getSession(input.bucket, input.sessionId);
    if (row?.lifecycleGeneration === input.generation && row.shutdown?.intent === intent
      && row.shutdown.phase.startsWith('finishing') && !this.sessionKillInFlight) await this.stopOwnedSession(input, intent);
  }

  private async revokeHermesShutdown(input: SessionStopRequest): Promise<boolean> {
    const repository = new D1SessionRepository(this.env.USAGE_DB);
    for (;;) {
      const row = await repository.getSession(input.bucket, input.sessionId);
      const job = row?.shutdown;
      if (!row || row.lifecycleGeneration !== input.generation || !job || job.phase === 'merged'
        || job.phase === 'memory-not-merged' || job.phase === 'uncertain') return false;
      if (job.phase.startsWith('killing')) return true;
      const uncertain = job.phase === 'consolidating' || job.phase === 'finishing-uncertain';
      // A confirmed no-op has no outstanding merge to retry after Kill.
      const skipped = job.phase === 'finishing' && !job.mergeVerified && job.revision === undefined;
      if (await repository.updateShutdown(row, { ...job, delete: false, phase: uncertain ? 'killing-uncertain' : 'killing',
        ...(skipped && { snapshotId: undefined }),
      })) {
        if (this.hermesAttempt?.generation === input.generation) this.hermesAttempt.abort.abort();
        return true;
      }
    }
  }

  /** Own claim through confirmation even if the invoking Worker disconnects. */
  async stopSession(input: SessionStopRequest): Promise<boolean> {
    return this.stopOwnedSession(input);
  }

  private async stopOwnedSession(input: SessionStopRequest, shutdownIntent?: string): Promise<boolean> {
    if (this.env.CONTAINER.idFromName(`${input.bucket}-${input.sessionId}`).toString() !== this.ctx.id.toString()) {
      throw new Error('Session stop address mismatch');
    }
    const pending = this.sessionStopInFlight;
    if (pending) {
      if (pending.bucket !== input.bucket || pending.sessionId !== input.sessionId || pending.generation !== input.generation) {
        throw new Error('Another session stop generation is in progress');
      }
      const completed = await pending.completion;
      if (completed || input.expectedLifecycleState) return completed;
      // An unguarded Stop may proceed after a conditional Delete was refused.
      return this.stopOwnedSession(input, shutdownIntent);
    }
    // Capture authority before ownership I/O: even a delayed old D1 reply
    // cannot authorize teardown after KILL or a replacement start supersedes it.
    const epoch = this._teardownEpoch;
    // Register the entire operation before any I/O, including its claim.
    const completion = Promise.resolve().then(() =>
      lifecycleStopSession(this.env, input, async owned => {
        if (this._teardownEpoch !== epoch || (shutdownIntent && this.sessionKillInFlight)) throw new Error('Session stop superseded');
        if (shutdownIntent) {
          const repository = new D1SessionRepository(this.env.USAGE_DB);
          if (!owned.shutdown?.phase.startsWith('finishing') || owned.shutdown.intent !== shutdownIntent
            || !await transitionShutdown(repository, input, shutdownIntent, owned.shutdown.phase, job => ({ ...job, teardownClaimed: true }))
            || this.sessionKillInFlight) throw new Error('Graceful teardown superseded');
        }
        const job = owned.shutdown;
        const hermesWriter = shutdownIntent !== undefined && job?.hermesDisabledAtStartup !== true
          && job?.sourceGeneration === undefined;
        const stopReason = queuedStopTrigger(job, shutdownIntent) ?? 'user';
        await this.destroyWithContext({ sessionId: owned.sessionId, lifecycleGeneration: owned.lifecycleGeneration,
          incidentId: owned.unreachableIncidentId ?? null, terminationIntentId: owned.terminationIntentId ?? undefined,
          reason: stopReason,
          ...(hermesWriter ? { hermesWriter: true as const } : {}) }, () => this.recordNativeStopExit({
            owner: input.bucket, session: input.sessionId, generation: input.generation,
            terminationIntentId: owned.terminationIntentId!, nativeStopReason: stopReason,
          }), shutdownIntent === undefined || job?.hermesDisabledAtStartup ? false
            : job?.sourceGeneration !== undefined ? 'not-applicable'
            : job?.finalSaveConfirmed === true ? true : 'unconfirmed',
          shutdownIntent !== undefined && owned.shutdown?.finalEventsAttempted === true,
          isPiWebEligible(owned) && job?.sourceGeneration === undefined ? async token => {
            const port = this.ctx.container?.getTcpPort(8080);
            if (!port) return;
            const signal = AbortSignal.timeout(2000);
            const response = await port.fetch(`http://localhost${PI_MODE_RECEIPT_PATH}`, {
              headers: { Authorization: `Bearer ${token}` }, signal,
            });
            if (!response.ok) { await response.body?.cancel(); return; }
            const value: unknown = JSON.parse(new TextDecoder().decode(await readBoundedResponse(response, 1024, 'Pi mode receipt', signal)));
            const receipt = PiModeReceiptSchema.safeParse(value);
            if (receipt.success && receipt.data.generation === input.generation && owned.terminationIntentId) {
              await new D1SessionRepository(this.env.USAGE_DB).recordPiSurface(input.bucket, input.sessionId, input.generation,
                receipt.data.sequence, receipt.data.surface, owned.terminationIntentId);
            }
          } : undefined);
        await this.recordHermesSettlement(input.sessionId, input.generation, owned);
      }, shutdownIntent)
    ).finally(() => {
      if (this.sessionStopInFlight?.completion === completion) this.sessionStopInFlight = undefined;
    });
    this.sessionStopInFlight = { ...input, completion };
    this.ctx.waitUntil(completion);
    return completion;
  }

  /** A caller-independent force lane, separate from any blocked graceful Stop. */
  async killSession(input: SessionStopRequest): Promise<void> {
    if (this.env.CONTAINER.idFromName(`${input.bucket}-${input.sessionId}`).toString() !== this.ctx.id.toString()) {
      throw new Error('Session KILL address mismatch');
    }
    const pending = this.sessionKillInFlight;
    if (pending) {
      if (pending.bucket !== input.bucket || pending.sessionId !== input.sessionId || pending.generation !== input.generation) {
        throw new Error('Another session KILL generation is in progress');
      }
      await pending.completion;
      return;
    }
    const completion: Promise<void> = Promise.resolve().then(async () => {
      let revoked = await this.revokeHermesShutdown(input);
      await lifecycleKillSession(this.lifecycleHost, input, async () => {
        // A queue acceptance racing Kill's D1 claim must not survive Kill.
        revoked = await this.revokeHermesShutdown(input) || revoked;
        await this.quiesceSessionStart();
      });
      if (revoked) {
        this.ctx.waitUntil(getBucketStorageOwner(this.env, input.bucket).wakeHermesShutdownQueue(input.bucket).catch(() => {
          this.logger.warn('Could not wake shutdown queue after Kill');
        }));
      }
    }).then(() => {
        const stop = this.sessionStopInFlight;
        if (stop?.bucket === input.bucket && stop.sessionId === input.sessionId && stop.generation === input.generation) {
          this.sessionStopInFlight = undefined;
        }
      }).finally(() => {
        if (this.sessionKillInFlight?.completion === completion) this.sessionKillInFlight = undefined;
      });
    this.sessionKillInFlight = { ...input, completion };
    this.ctx.waitUntil(completion);
    await completion;
  }

  /** Parent-only Enterprise session authority; never exported to container env vars. */
  async bindReviewHuman(input: {
    bucket: string; sessionId: string; generation: number;
    human: VerifiedHumanAccessClaims; accessJwt: string;
  } | null, expected?: Parameters<typeof bindReviewSessionHuman>[2]): Promise<void> {
    await bindReviewSessionHuman(this as unknown as Parameters<typeof bindReviewSessionHuman>[0], input, expected);
  }

  _browserAcquisition?: Promise<string>;

  async getOwnedBrowser(ref: BrowserOwnerReference, operation: BrowserOperation): Promise<string> {
    return ownedBrowser(this.interceptionHost, ref, operation);
  }

  async getPersonalPiSession(ref: { bucket: string; sessionId: string; email: string }, ordinaryOnly = false): Promise<{
    generation: number; groups: string[];
  }> {
    return await getPersonalPiSession(this.interceptionHost, ref, ordinaryOnly);
  }

  async openReviewHuman(ref: { bucket: string; sessionId: string; email: string }): Promise<{
    human: VerifiedHumanAccessClaims; accessJwt: string; generation: number;
  }> {
    return openReviewSessionHuman(this as unknown as Parameters<typeof openReviewSessionHuman>[0], ref);
  }

  /** Join Pi evidence and observed Git success in either arrival order, without starting work. */
  async getReviewLifecycleGeneration(ref: { bucket: string; sessionId: string; email: string }): Promise<number> {
    await openReviewSessionHuman(this as unknown as Parameters<typeof openReviewSessionHuman>[0], ref);
    const generation = await this.ctx.storage.get<number>('lifecycleGeneration');
    if (!Number.isSafeInteger(generation) || !generation || generation < 1) throw Error('Lifecycle unavailable');
    return generation;
  }

  private async putReviewEvidence<T extends { generation: number }>(key: string, value: T): Promise<void> {
    await this.ctx.storage.transaction(async txn => {
      const [generation, shutdown] = await Promise.all([
        txn.get<number>('lifecycleGeneration'), txn.get('shutdownRequested'),
      ]);
      if (generation !== value.generation || shutdown !== undefined) throw Error('Review lifecycle changed');
      await txn.put(key, value);
    });
  }

  async stageBoundaryInput(value: { sessionId: string; generation: number; input: BoundaryInput;
    owner?: string; repository?: string; ref?: string }): Promise<{
    generation: number; input: BoundaryInput; push: { owner: string; repository: string; ref: string; head: string };
  } | null> {
    if (!this._bucketName || !this._userEmail || value.sessionId !== this._sessionId) {
      throw new Error('Boundary session unavailable');
    }
    const authority = await openReviewSessionHuman(this as unknown as Parameters<typeof openReviewSessionHuman>[0], {
      bucket: this._bucketName, sessionId: value.sessionId, email: this._userEmail,
    });
    const input = parseBoundedBoundaryInput(value.input);
    await this.putReviewEvidence('review:boundary-input', {
      sessionId: value.sessionId, generation: value.generation, subject: authority.human.subject, input,
      owner: value.owner, repository: value.repository, ref: value.ref,
    });
    return this.getReadyBoundary({ bucket: this._bucketName, sessionId: value.sessionId,
      email: this._userEmail, generation: value.generation });
  }

  async stagePushEvidence(value: { sessionId: string; generation: number; owner: string; repository: string;
    ref: string; head: string }): Promise<{
    generation: number; input: BoundaryInput; push: { owner: string; repository: string; ref: string; head: string };
  } | null> {
    if (!this._bucketName || !this._userEmail || this._sessionId !== value.sessionId
      || !/^[A-Za-z0-9_.-]+$/.test(value.owner) || !/^[A-Za-z0-9_.-]+$/.test(value.repository)
      || !/^refs\/heads\/[A-Za-z0-9._/-]+$/.test(value.ref) || !/^[a-f0-9]{40}$/i.test(value.head)) {
      throw new Error('Invalid push evidence');
    }
    const authority = await openReviewSessionHuman(this as unknown as Parameters<typeof openReviewSessionHuman>[0], {
      bucket: this._bucketName, sessionId: value.sessionId, email: this._userEmail,
    });
    await this.putReviewEvidence('review:push-evidence', { ...value, subject: authority.human.subject,
      observedAt: Date.now() });
    return this.getReadyBoundary({ bucket: this._bucketName, sessionId: value.sessionId,
      email: this._userEmail, generation: value.generation });
  }

  async stagePrCreationEvidence(value: { sessionId: string; generation: number; pullRequest: number;
    repositoryId: number; repositoryNodeId: string; pullRequestNodeId: string;
    owner: string; repository: string; head: string;
    headRefName: string; baseRefName: string }): Promise<{
    generation: number; input: BoundaryInput; push: { owner: string; repository: string; ref: string; head: string };
    creation?: { repositoryNodeId: string; pullRequestNodeId: string;
      headRefName: string; baseRefName: string };
  } | null> {
    if (!this._bucketName || !this._userEmail || this._sessionId !== value.sessionId
      || !Number.isSafeInteger(value.pullRequest) || value.pullRequest < 1
      || !Number.isSafeInteger(value.repositoryId) || value.repositoryId < 1
      || !/^[A-Za-z0-9_.-]+$/.test(value.owner) || !/^[A-Za-z0-9_.-]+$/.test(value.repository)
      || !/^[a-f0-9]{40}$/i.test(value.head)
      || !/^[A-Za-z0-9_=-]{1,256}$/.test(value.pullRequestNodeId)
      || !/^[A-Za-z0-9_=-]{1,256}$/.test(value.repositoryNodeId)
      || !/^[A-Za-z0-9._/-]{1,200}$/.test(value.headRefName)
      || !/^[A-Za-z0-9._/-]{1,200}$/.test(value.baseRefName)) throw Error('Invalid PR creation evidence');
    const authority = await openReviewSessionHuman(this as unknown as Parameters<typeof openReviewSessionHuman>[0], {
      bucket: this._bucketName, sessionId: value.sessionId, email: this._userEmail,
    });
    await this.putReviewEvidence('review:pr-creation', { ...value, subject: authority.human.subject,
      observedAt: Date.now() });
    return this.getReadyBoundary({ bucket: this._bucketName, sessionId: value.sessionId,
      email: this._userEmail, generation: value.generation });
  }

  async getReadyBoundary(ref: { bucket: string; sessionId: string; email: string; generation: number }): Promise<{
    generation: number; input: BoundaryInput; push: { owner: string; repository: string; ref: string; head: string };
    creation?: { repositoryNodeId: string; pullRequestNodeId: string;
      headRefName: string; baseRefName: string };
  } | null> {
    const authority = await openReviewSessionHuman(this as unknown as Parameters<typeof openReviewSessionHuman>[0], ref);
    const current = await this.getReviewLifecycleGeneration(ref);
    if (current !== ref.generation) return null;
    const [staged, push, creation] = await Promise.all([
      this.ctx.storage.get<{ sessionId: string; generation: number; subject: string; input: BoundaryInput;
        owner?: string; repository?: string; ref?: string }>('review:boundary-input'),
      this.ctx.storage.get<{ sessionId: string; generation: number; subject: string; owner: string; repository: string;
        ref: string; head: string; observedAt: number }>('review:push-evidence'),
      this.ctx.storage.get<{ sessionId: string; generation: number; subject: string; pullRequest: number;
        repositoryId: number; repositoryNodeId: string; pullRequestNodeId: string;
        owner: string; repository: string; head: string;
        headRefName: string; baseRefName: string; observedAt: number }>('review:pr-creation'),
    ]);
    if (!staged || staged.sessionId !== ref.sessionId || staged.generation !== ref.generation
      || staged.subject !== authority.human.subject) return null;
    if (push && push.sessionId === ref.sessionId && push.generation === ref.generation
      && push.subject === authority.human.subject
      && push.head === staged.input.targetHead && Number.isFinite(push.observedAt)
      && push.observedAt <= Date.now() && push.observedAt >= Date.now() - 5 * 60_000
      && (!staged.owner || staged.owner.toLowerCase() === push.owner.toLowerCase())
      && (!staged.repository || staged.repository.toLowerCase() === push.repository.toLowerCase())) {
      return { generation: ref.generation, input: structuredClone(staged.input), push: {
        owner: push.owner, repository: push.repository, ref: push.ref, head: push.head,
      } };
    }
    if (creation && creation.sessionId === ref.sessionId && creation.generation === ref.generation
      && creation.subject === authority.human.subject
      && creation.pullRequest === staged.input.pullRequest
      && creation.repositoryId === staged.input.repositoryId
      && creation.head === staged.input.targetHead && Number.isFinite(creation.observedAt)
      && creation.observedAt <= Date.now() && creation.observedAt >= Date.now() - 5 * 60_000
      && staged.owner?.toLowerCase() === creation.owner.toLowerCase()
      && staged.repository?.toLowerCase() === creation.repository.toLowerCase()
      && staged.ref === `refs/heads/${creation.headRefName}`) {
      return { generation: ref.generation, input: structuredClone(staged.input), push: {
        owner: creation.owner, repository: creation.repository,
        ref: staged.ref, head: creation.head,
      }, creation: { repositoryNodeId: creation.repositoryNodeId,
        pullRequestNodeId: creation.pullRequestNodeId,
        headRefName: creation.headRefName, baseRefName: creation.baseRefName } };
    }
    return null;
  }

  async getBoundaryInput(ref: { bucket: string; sessionId: string; email: string }): Promise<BoundaryInput | null> {
    const authority = await openReviewSessionHuman(this as unknown as Parameters<typeof openReviewSessionHuman>[0], ref);
    const record = await this.ctx.storage.get<{
      sessionId: string; subject: string; input: BoundaryInput;
    }>('review:boundary-input');
    return record?.sessionId === ref.sessionId && record.subject === authority.human.subject
      ? structuredClone(record.input) : null;
  }

  /** Invoke the superclass destroy (SDK teardown). Used by container-lifecycle. */
  superDestroy(): Promise<void> {
    return super.destroy();
  }

  // Note: we intentionally do NOT override onActivityExpired() anymore. With
  // sleepAfter pinned to 24h the SDK's timer effectively never fires, and
  // collectMetrics() owns all idle-stop decisions. If an idle container does
  // reach the 24h ceiling, the SDK's default onActivityExpired will stop it,
  // which is the correct fallback.

  /** Called when the container stops. */
  override async onStop(): Promise<void> {
    await lifecycleOnStop(this.lifecycleHost);
  }

  /** Called when the container encounters an error. */
  override async onError(error: unknown): Promise<void> {
    await lifecycleOnError(this.lifecycleHost, error);
  }

}
