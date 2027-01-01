import { z } from 'zod';
import { brandFonts, uiScales } from '../../../src/lib/brand-fonts';
import { validFolderTotals } from '../../../src/lib/storage-folder-totals';
import { parseCapabilitySummary } from '../../../src/lib/ai-capability-discovery/contract';

// REQ-ENTERPRISE-074: one strict shared decoder for current and historical evidence.
export const CapabilitySummarySchema = z.unknown().transform((value, context) => {
  try { return parseCapabilitySummary(value); }
  catch { context.addIssue({ code: 'custom', message: 'Invalid capability evidence' }); return z.NEVER; }
});

// Agent type enum
export const AgentTypeSchema = z.enum(['claude-code', 'codex', 'copilot', 'antigravity', 'opencode', 'pi', 'bash']);

export const PiReasoningLevelSchema = z.enum(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
export const ReasoningScalarSchema = z.union([z.string(), z.number().finite(), z.boolean(), z.null()]);
export const ProfileRevisionRefSchema = z.object({
  id: z.string().min(1),
  revision: z.number().int().positive(),
  hash: z.string().regex(/^[0-9a-f]{64}$/),
});

const ReasoningMappingSchema = z.object({
  removePaths: z.array(z.string()),
  writes: z.array(z.object({ path: z.string(), value: ReasoningScalarSchema })),
});

const ReasoningEvidenceSchema = z.object({
  id: z.string().optional(),
  status: z.string().optional(),
  current: z.boolean().optional(),
  toolReplay: z.boolean().optional(),
  observedAt: z.string().optional(),
}).passthrough();

const ReasoningProfileCatalogEntrySchema = ProfileRevisionRefSchema.extend({
  name: z.string().optional(),
  description: z.string().optional(),
  family: z.string().optional(),
  enabled: z.boolean().optional(),
  assignable: z.boolean().optional(),
  classification: z.string().optional(),
  ingressContract: z.string().optional(),
  reasoningMode: z.enum(['pi-levels', 'provider-default']).optional(),
  supportedLevels: z.array(PiReasoningLevelSchema),
  unsupportedLevels: z.array(PiReasoningLevelSchema).optional(),
  levels: z.partialRecord(PiReasoningLevelSchema, z.array(z.object({ path: z.string(), value: ReasoningScalarSchema }))).optional(),
  aliases: z.partialRecord(PiReasoningLevelSchema, PiReasoningLevelSchema).optional(),
  removePaths: z.array(z.string()).optional(),
  offSemantics: z.union([
    z.string(),
    z.object({ status: z.string().optional(), path: z.string().optional(), value: ReasoningScalarSchema.optional() }),
  ]).optional(),
  limitations: z.array(z.string()).optional(),
  validatedTransports: z.array(z.string()).optional(),
  toolCompatibility: z.object({
    status: z.string().optional(),
    levels: z.array(PiReasoningLevelSchema).optional(),
  }).passthrough().optional(),
  originallyCreatedAgainst: z.record(z.string(), z.unknown()).optional(),
  validatedAgainst: z.array(z.record(z.string(), z.unknown())).optional(),
}).passthrough().transform((profile) => ({ ...profile, name: profile.name ?? profile.id }));

const ReasoningCompatibilityNoticeSchema = z.object({
  id: z.string(),
  name: z.string().optional(),
  title: z.string().optional(),
  assignable: z.literal(false),
  summary: z.string().optional(),
  classification: z.string().optional(),
  limitations: z.array(z.string()).optional(),
}).passthrough().transform((notice) => ({ ...notice, name: notice.name ?? notice.title ?? notice.id }));

export const ReasoningCatalogSchema = z.object({
  schemaVersion: z.literal(1),
  profiles: z.array(ReasoningProfileCatalogEntrySchema),
  notices: z.array(ReasoningCompatibilityNoticeSchema),
  usage: z.array(z.object({ profileRef: ProfileRevisionRefSchema, routes: z.array(z.string()) })),
  routes: z.array(z.string()),
  routeCatalogStatus: z.enum(['ready', 'unavailable']),
  providers: z.array(z.object({ provider: z.string(), label: z.string(), configured: z.boolean(), defaultSelection: z.boolean(), supported: z.boolean(), custom: z.boolean().optional() })).optional(),
  providerCatalogStatus: z.enum(['ready', 'unavailable']).optional(),
  reconciliation: z.object({
    status: z.enum(['unchanged', 'applied']),
    removedDynamicRoutes: z.array(z.string().min(1)),
    removedNativeTargetIds: z.array(z.string().uuid()),
    revision: z.number().int().nonnegative(),
  }).optional(),
  connection: z.object({ status: z.enum(['ready', 'missing', 'permission-denied', 'unavailable']), message: z.string() }).optional(),
});

const ReasoningRouteLegSchema = z.object({
  nodeId: z.string(),
  provider: z.string(),
  declaredModel: z.string(),
  customProviderBackend: z.string().optional(),
  profileRef: ProfileRevisionRefSchema.optional(),
  evidence: ReasoningEvidenceSchema.optional(),
  paths: z.array(z.string()).optional(),
}).passthrough();

export const ReasoningRouteVerificationSchema = z.object({
  schemaVersion: z.literal(1),
  method: z.literal('administrator').optional(),
  profileRef: ProfileRevisionRefSchema,
  routeVersion: z.string(),
  inventoryDigest: z.string(),
  connectionFingerprint: z.string(),
  canaryVersion: z.string(),
  supportedLevels: z.array(PiReasoningLevelSchema),
  scope: z.enum(['single-model', 'observed-path']),
  checkedAt: z.string(),
  capabilities: CapabilitySummarySchema.optional(),
});

export const ReasoningRouteInventorySchema = z.object({
  inventoryDigest: z.string().optional(),
  verification: ReasoningRouteVerificationSchema.optional(),
  route: z.string().optional(),
  routeVersion: z.string().optional(),
  versionId: z.string().optional(),
  legs: z.array(ReasoningRouteLegSchema),
  paths: z.array(z.record(z.string(), z.unknown())).optional(),
  commonMapping: z.object({
    levels: z.partialRecord(PiReasoningLevelSchema, ReasoningMappingSchema),
    digest: z.string(),
  }).optional(),
  commonLevels: z.array(PiReasoningLevelSchema).optional(),
  warnings: z.array(z.string()).optional(),
}).passthrough();

// Public diagnostic projection: never carry raw provider bodies or replay state.
export const ReasoningDiscoveryDiagnosticSchema = z.object({
  levels: z.array(PiReasoningLevelSchema).max(7),
  stage: z.enum(['reasoning', 'tool-call', 'tool-replay', 'final-response', 'cache-fill', 'cache-read', 'branch-correlation']),
  code: z.string().regex(/^[a-z0-9_]{1,64}$/),
  status: z.number().int().min(100).max(599).optional(),
  transport: z.enum(['rest', 'compat', 'bedrock-invoke', 'bedrock-eventstream']).optional(),
  providerCode: z.union([z.string().regex(/^[A-Za-z0-9._-]{1,64}$/), z.number().finite()]).optional(),
  providerType: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/).optional(),
  effectiveFinishReason: z.enum(['stop', 'length', 'tool_calls', 'content_filter', 'function_call']).optional(),
  cacheWriteTokens: z.number().int().nonnegative().optional(),
  cacheReadTokens: z.number().int().nonnegative().optional(),
  cacheReadAttempted: z.boolean().optional(),
});

export const ReasoningDiscoveryResultSchema = z.object({
  capabilitySummary: CapabilitySummarySchema.optional(),
  checkId: z.string().optional(),
  verification: ReasoningRouteVerificationSchema.optional(),
  classification: z.string(),
  warnings: z.array(z.string()).optional(),
  accounting: z.object({
    logicalProbes: z.number().int().nonnegative().optional(),
    httpAttempts: z.number().int().nonnegative().optional(),
  }).passthrough().optional(),
  supportedLevels: z.array(PiReasoningLevelSchema).optional(),
  evidence: ReasoningEvidenceSchema.optional(),
  normalizedDraft: z.record(z.string(), z.unknown()).optional(),
}).passthrough();

// Canonical TabConfigSchema definition (single source of truth, CF-018).
// The worker copy (src/lib/schemas.ts) re-exports this exact object so both
// build targets share one definition. This module stays pure Zod (no DOM/Solid
// deps) precisely so the Workers runtime and test pool can import it. The
// cross-tier parity guard (src/__tests__/contract/schemas.test.ts) verifies the
// re-export resolves to an identical schema (CF-010).
export const TabConfigSchema = z.object({
  id: z.string().regex(/^[1-6]$/, 'Tab id must be "1" through "6"'),
  command: z.string().max(200),
  label: z.string().max(50),
});

// Session mode and startup workspace enums
export const SessionModeSchema = z.enum(['default', 'advanced']);
export const SessionWorkspaceSchema = z.enum(['terminal', 'vscode']);
export const TerminalModeSchema = z.enum(['classic', 'herdr']);

export const AccessTierSchema = z.enum(['pending', 'standard', 'advanced', 'blocked']);
export const SubscriptionTierSchema = z.enum([
  'blocked', 'pending', 'free', 'trial', 'standard', 'advanced', 'max', 'unlimited',
]);

export const AuthStatusResponseSchema = z.object({
  email: z.string(),
  accessTier: AccessTierSchema,
  subscriptionTier: SubscriptionTierSchema.optional(),
  role: z.enum(['admin', 'user']),
  turnstileSiteKey: z.string().nullable().optional(),
  requestedAt: z.string().nullable().optional(),
  onboardingComplete: z.boolean().optional(),
  hasSubscribed: z.boolean().optional(),
  trialUsed: z.boolean().optional(),
  sessionMode: z.enum(['default', 'advanced']).optional(),
  subscribedMode: z.enum(['default', 'advanced']).optional(),
  currency: z.string().optional(),
  billingStatus: z.string().nullable().optional(),
  userCapacityReached: z.boolean().optional(),
  enterpriseMode: z.boolean().optional(),
  saasMode: z.boolean().optional(),
});

export const AuthProvidersResponseSchema = z.object({
  providers: z.array(z.object({
    id: z.string(),
    type: z.string(),
    name: z.string(),
    loginUrl: z.string().optional(),
  })),
});

// User preferences schema
export const UserPreferencesSchema = z.object({
  appearance: z.object({
    accentColor: z.string().regex(/^#[0-9a-f]{6}$/i).optional(),
    fontFamily: z.enum(brandFonts.ids).optional(),
    uiScale: z.literal(uiScales).optional(),
  }).optional(),
  lastAgentType: AgentTypeSchema.optional(),
  herdrEnabled: z.boolean().optional(),
  workspaceSyncEnabled: z.boolean().optional(),
  fastStartEnabled: z.boolean().optional(),
  strictGraphValidation: z.boolean().optional(),
  showTips: z.boolean().optional(),
  tipsDefault: z.boolean().optional(),
  tipsRevision: z.number().int().nonnegative().optional(),
  sessionMode: SessionModeSchema.optional(),
  defaultWorkspace: SessionWorkspaceSchema.optional(),
  defaultPiSurface: z.enum(['chat', 'terminal']).optional(),
  sleepAfter: z.enum(['5m', '15m', '30m', '1h', '2h', '4h', '8h', '12h']).optional(),
  userTimezone: z.string().optional(),
  managedEnvironmentApplied: z.object({
    digest: z.string().regex(/^[0-9a-f]{64}$/),
    managedExtensionsDigest: z.string().regex(/^[0-9a-f]{64}$/).optional(),
    sequence: z.number().int().positive(),
    mode: SessionModeSchema,
    appliedAt: z.string(),
  }).optional(),
});

const shutdownProjection = {
  shutdownPhase: z.enum(['queued', 'saving', 'consolidating', 'finishing', 'memory-not-merged', 'save-unconfirmed']).optional(),
  pendingDelete: z.boolean().optional(),
  retryingMemory: z.boolean().optional(),
  snapshotUnavailable: z.boolean().optional(),
  mergeFailure: z.enum(['default-model', 'no-snapshot']).optional(),
};

const cardSummary = {
  transcriptBytes: z.number().int().nonnegative().optional(),
  restoreRepoCount: z.number().int().min(0).max(21).optional(),
  lastStartedAt: z.string().optional(),
  lastActiveAt: z.string().optional(),
};

// Shared base schema for session objects (used by response schemas below)
export const SessionSchema = z.object({
  id: z.string(),
  name: z.string(),
  createdAt: z.string(),
  lastAccessedAt: z.string(),
  ...cardSummary,
  status: z.enum(['stopped', 'starting', 'running', 'unreachable', 'stopping']).optional(),
  lifecycle: z.enum(['stopped', 'starting', 'running', 'unreachable', 'stopping']).optional(),
  generation: z.number().int().nonnegative().optional(),
  revision: z.number().int().nonnegative().optional(),
  unreachableDeadlineMs: z.number().int().nonnegative().optional(),
  ...shutdownProjection,
  agentType: AgentTypeSchema.optional(),
  workspace: SessionWorkspaceSchema.default('terminal'),
  terminalMode: TerminalModeSchema.default('classic'),
  piSurface: z.enum(['terminal', 'chat']).optional(),
  effectivePiSurface: z.enum(['terminal', 'chat']).optional(),
  editorReady: z.boolean().optional(),
  editorReadyError: z.boolean().optional(),
  tabConfig: z.array(TabConfigSchema).optional(),
});

// Response schemas for API endpoints - these are the strict, runtime-validated schemas.
// Previously duplicated in client.ts (strict) and here (loose). Now consolidated as the single source of truth.

export const UserResponseSchema = z.object({
  email: z.string(),
  authenticated: z.boolean(),
  bucketName: z.string(),
  workerName: z.string().optional(),
  role: z.enum(['admin', 'user']).optional(),
  accessTier: AccessTierSchema.optional(),
  subscriptionTier: SubscriptionTierSchema.optional(),
  onboardingActive: z.boolean().optional(),
  saasMode: z.boolean().optional(),
  onboardingComplete: z.boolean().optional(),
  hasSubscribed: z.boolean().optional(),
  subscribedMode: z.enum(['default', 'advanced']).optional(),
  enterpriseMode: z.boolean().optional(),
  allowedModes: z.array(SessionModeSchema).optional(),
  operatorsAvailable: z.boolean().optional(),
  operatorPermissions: z.object({ use: z.boolean(), createPrivate: z.boolean(), schedule: z.boolean(), manageShared: z.boolean() }).optional(),
  operatorManagementEligible: z.boolean().optional(),
  // REQ-ENTERPRISE-019: view-only storage. Without this field the strict schema
  // strips the server's `downloadsDisabled` on parse, leaving the client flag
  // (App.tsx hydration and identity revalidation) permanently false.
  downloadsDisabled: z.boolean().optional(),
  // REQ-ENTERPRISE-003: the creation-selectable agent set (wizard-chosen active
  // agents + bash in enterprise; the full enum otherwise). Optional so an older
  // worker's response still parses; the dialog then falls back to its static list.
  allowedAgents: z.array(AgentTypeSchema).optional(),
});

export const SessionsResponseSchema = z.object({
  sessions: z.array(SessionSchema),
});

export const CreateSessionResponseSchema = z.object({
  session: SessionSchema,
});

// InitStage enum values from types.ts
export const InitStageSchema = z.enum(['creating', 'starting', 'syncing', 'mounting', 'verifying', 'ready', 'error', 'stopped']);

export const StartupStatusResponseSchema = z.object({
  stage: InitStageSchema,
  confirmedStopped: z.literal(true).optional(),
  revision: z.number().int().nonnegative().optional(),
  generation: z.number().int().nonnegative().optional(),
  progress: z.number(),
  message: z.string(),
  details: z.object({
    bucketName: z.string(),
    container: z.string(),
    path: z.string(),
    containerStatus: z.string().optional(),
    syncStatus: z.enum(['pending', 'syncing', 'success', 'failed', 'skipped']).optional(),
    syncError: z.string().nullable().optional(),
    restoreWarning: z.string().optional(),
    healthServerOk: z.boolean().optional(),
    terminalServerOk: z.boolean().optional(),
    terminalStartupQuestion: z.boolean().optional(),
    effectivePiSurface: z.enum(['terminal', 'chat']).optional(),
    repositoryRestore: z.enum(['pending', 'restoring', 'complete', 'issues']).optional(),
    repositoryRestoreRepos: z.array(z.string().regex(/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/)).max(21).optional().catch(undefined),
    editorReady: z.boolean().optional(),
    cpu: z.string().optional(),
    mem: z.string().optional(),
    hdd: z.string().optional(),
  }),
  error: z.string().optional(),
});

// Batch session status response schema
export const BatchSessionStatusResponseSchema = z.object({
  statuses: z.record(z.string(), z.object({
    status: z.enum(['stopped', 'starting', 'running', 'unreachable', 'stopping']),
    lifecycle: z.enum(['stopped', 'starting', 'running', 'unreachable', 'stopping']).optional(),
    generation: z.number().int().nonnegative().optional(),
    revision: z.number().int().nonnegative().optional(),
    unreachableDeadlineMs: z.number().int().nonnegative().optional(),
    ...shutdownProjection,
    piSurface: z.enum(['terminal', 'chat']).optional(),
    effectivePiSurface: z.enum(['terminal', 'chat']).optional(),
    ptyActive: z.boolean().optional(),
    startupStage: z.string().optional(),
    ...cardSummary,
    transcriptBytes: cardSummary.transcriptBytes.nullable(),
    lastStartedAt: z.string().nullable().optional(),
    lastActiveAt: z.string().nullable().optional(),
    editorReady: z.boolean().optional(),
    editorReadyError: z.boolean().optional(),
    metrics: z.object({
      cpu: z.string().optional(),
      mem: z.string().optional(),
      hdd: z.string().optional(),
      syncStatus: z.string().optional(),
      updatedAt: z.string().optional(),
    }).optional(),
  })),
});

export const SessionAncillaryStatusResponseSchema = z.object({
  maxSessions: z.number(),
  storageStats: z.object({
    totalFiles: z.number(),
    totalFolders: z.number(),
    totalSizeBytes: z.number(),
  }).optional(),
  usage: z.object({
    dailySeconds: z.number(),
    monthlySeconds: z.number(),
    monthlyQuotaSeconds: z.number().nullable(),
    tier: z.string(),
  }).optional(),
  preseedNeedsUpgrade: z.boolean().optional(),
  preseedUpgradeTarget: z.string().min(1).optional(),
  managedReleaseStatus: z.enum(['current', 'upgrading', 'update_pending']).optional(),
  managedReleaseBlockedReason: z.literal('runtime_incompatible').optional(),
  managedReleaseProgress: z.object({
    phase: z.enum(['planning', 'writing', 'finalizing']),
    completed: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    total: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  }).refine((progress) => progress.completed <= progress.total).optional(),
  // REQ-ENTERPRISE-020: Governed Mode regime migration flags.
  bucketMigrating: z.boolean().optional(),
  bucketMigrationPending: z.boolean().optional(),
  bucketMigrationHaltedAt: z.string().optional(),
  // REQ-ENTERPRISE-020: 0–99 re-encrypt progress % for the Migrating button (absent until known).
  bucketMigrationPercent: z.number().optional(),
});

// Setup API schemas - moved from client.ts (strict versions)
export const SetupStatusResponseSchema = z.object({
  configured: z.boolean(),
  tokenDetected: z.boolean().optional(),
  customDomain: z.string().optional(),
  saasMode: z.boolean().optional(),
  enterpriseMode: z.boolean().optional(),
  onboardingMode: z.boolean().optional(),
});

export const DetectTokenResponseSchema = z.object({
  detected: z.boolean(),
  valid: z.boolean().optional(),
  account: z.object({ id: z.string(), name: z.string() }).optional(),
  error: z.string().optional(),
});

// Feature C reasoning levels, shared by the prefill default-route + UI selector.
// Mirrors Pi's thinking-level enum exactly (see ReasoningLevel in stores/setup.ts
// and reasoningSchema in src/routes/setup/index.ts) — the backend persists all
// seven grades, so read-back must accept them all or saved config breaks prefill.
const RouteReasoningSchema = z.enum(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);

export const SetupPrefillResponseSchema = z.object({
  customDomain: z.string().optional(),
  adminUsers: z.array(z.string()).default([]),
  allowedUsers: z.array(z.string()).default([]),
  // Feature A: Access-group chip list (was a single CSV string).
  enterpriseAccessGroup: z.array(z.string()).default([]),
  // REQ-ENTERPRISE-014: admin Access-group chip list (Setup access, not routing).
  adminAccessGroup: z.array(z.string()).default([]),
  // Feature C: route catalog + optional default route.
  dynamicRoutes: z.array(z.string()).default([]),
  defaultRoute: z.object({ route: z.string(), reasoning: RouteReasoningSchema }).nullable().default(null),
  // REQ-ENTERPRISE-012: per-route context window map (route name -> tokens).
  routeContextWindows: z.record(z.string(), z.number()).default({}),
  routeReasoningProfiles: z.record(z.string(), z.enum(['workers-ai-gpt-oss', 'workers-ai-glm-5.3', 'workers-ai-kimi-k2.6'])).default({}),
  // REQ-BROWSER-007: admin Browser Rendering token state (masked — the server returns
  // only whether it is set, never the token) + the non-secret account id.
  browserRenderTokenSet: z.boolean().default(false),
  browserRenderAccountId: z.string().default(''),
  // REQ-ENTERPRISE-017: AI Gateway state (masked — the server returns only whether the
  // token is set, never the token) + the non-secret gateway URL.
  aigTokenSet: z.boolean().default(false),
  aigGatewayUrl: z.string().default(''),
  aigGatewayId: z.string().default(''),
  // REQ-GITHUB-008: enterprise GitHub provider config (masked — the server returns only
  // whether each client secret is set, never the secrets) + the non-secret client ids.
  githubProviderType: z.enum(['app', 'oauth']).nullable().default(null),
  githubAppClientId: z.string().default(''),
  githubAppClientSecretSet: z.boolean().default(false),
  githubOauthClientId: z.string().default(''),
  githubOauthClientSecretSet: z.boolean().default(false),
  // Connect-to-Cloudflare OAuth client (masked — only whether the secret is set) +
  // the non-secret client id. Surfaced in any mode (the Setup wizard is admin-gated).
  cloudflareOauthClientId: z.string().default(''),
  cloudflareOauthClientSecretSet: z.boolean().default(false),
  // Deployment-level managed environment. The PAT itself is write-only;
  // prefill carries only the masked configured flag and bounded release status.
  managedEnvironment: z.object({
    enabled: z.boolean(),
    configured: z.boolean(),
    repository: z.string(),
    personalAccessTokenSet: z.boolean(),
    publicKeyFingerprint: z.string(),
    immutableResources: z.boolean().default(false),
    disableUserCreatedResources: z.boolean().default(false),
    activeReleaseTag: z.string().optional(),
    activeSequence: z.number().int().positive().optional(),
    activeDigestPrefix: z.string().optional(),
    freshness: z.enum(['unconfigured', 'disabled', 'fresh', 'stale', 'degraded']),
    lastCheckedAt: z.string().optional(),
    patExpiryState: z.enum(['unknown', 'valid', 'expiring', 'expired']),
    lastError: z.string().optional(),
  }).default({
    enabled: false,
    configured: false,
    repository: '',
    personalAccessTokenSet: false,
    publicKeyFingerprint: '',
    immutableResources: false,
    disableUserCreatedResources: false,
    freshness: 'unconfigured',
    patExpiryState: 'unknown',
  }),
  // REQ-ENTERPRISE-013: per-group routing map (route names only, no secrets).
  groupRouting: z
    .record(z.string(), z.object({
      routes: z.array(z.string()),
      defaultRoute: z.string(),
      reasoning: RouteReasoningSchema,
    }))
    .default({}),
  // REQ-ENTERPRISE-016: strict gateway egress toggle (default OFF on absent).
  strictGatewayEgress: z.boolean().default(false),
  // REQ-ENTERPRISE-018: Governed Mode (R2 SSE-C disable) toggle (default OFF on absent).
  r2SseDisabled: z.boolean().default(false),
  // View-only-storage toggle (default OFF on absent).
  downloadsDisabled: z.boolean().default(false),
  // REQ-ENTERPRISE-025: active coding agents + the wizard-governable universe
  // (absent for non-enterprise / older workers; default [] hides the section).
  activeAgents: z.array(AgentTypeSchema).default([]),
  configurableAgents: z.array(AgentTypeSchema).default([]),
});

// User management schemas - moved from client.ts (strict versions)
export const UserEntrySchema = z.object({
  email: z.string(),
  addedBy: z.string(),
  addedAt: z.string(),
  role: z.enum(['admin', 'user']).default('user'),
  accessTier: AccessTierSchema.optional(),
  subscriptionTier: SubscriptionTierSchema.optional(),
  subscribedMode: z.enum(['default', 'advanced']).optional(),
});

export const GetUsersResponseSchema = z.object({
  users: z.array(UserEntrySchema),
  maxUsers: z.number().optional(),
});

// Storage API schemas
const StorageObjectSchema = z.object({
  key: z.string(),
  size: z.number(),
  lastModified: z.string(),
  etag: z.string().optional(),
});

export const StorageListResultSchema = z.object({
  objects: z.array(StorageObjectSchema),
  prefixes: z.array(z.string()),
  isTruncated: z.boolean(),
  nextContinuationToken: z.string().nullable().optional(),
});

export const UploadResponseSchema = z.object({
  key: z.string(),
  size: z.number().optional(),
});

export const DeleteResponseSchema = z.object({
  deleted: z.array(z.string()),
  deletedPrefixes: z.array(z.object({ prefix: z.string(), count: z.number() })).optional(),
  errors: z.array(z.object({ key: z.string(), error: z.string() })),
});


export const MultipartInitResponseSchema = z.object({
  uploadId: z.string(),
  key: z.string(),
});

export const MultipartPartResponseSchema = z.object({
  etag: z.string(),
});

export const MultipartCompleteResponseSchema = z.object({
  key: z.string(),
});

// Storage stats
export const StorageStatsResponseSchema = z.object({
  totalFiles: z.number(),
  totalFolders: z.number(),
  totalSizeBytes: z.number(),
  bucketName: z.string().optional(),
  maxStorageBytes: z.number().nullable().optional(),
  folderTotals: z.unknown().optional(),
}).transform(({ folderTotals, ...stats }) => {
  const valid = stats.bucketName && validFolderTotals(folderTotals, stats);
  return { ...stats, ...(valid ? { folderTotals: valid } : {}) };
});

export const RecreateGettingStartedDocsResponseSchema = z.object({
  success: z.boolean(),
  bucketCreated: z.boolean(),
  written: z.array(z.string()),
  skipped: z.array(z.string()),
});

export const RecreateAgentConfigsResponseSchema = z.object({
  success: z.boolean(),
  bucketCreated: z.boolean(),
  written: z.array(z.string()),
  skipped: z.array(z.string()),
  deleted: z.array(z.string()).optional(),
  warnings: z.array(z.string()).optional(),
  managedReleaseProgress: z.object({
    phase: z.enum(['planning', 'writing', 'finalizing']),
    completed: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    total: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  }).refine((progress) => progress.completed <= progress.total).optional(),
});

// Storage preview (discriminated by type)
export const StoragePreviewTextResponseSchema = z.object({
  type: z.literal('text'),
  content: z.string(),
  size: z.number(),
  lastModified: z.string(),
});

export const StoragePreviewImageResponseSchema = z.object({
  type: z.literal('image'),
  url: z.string(),
  size: z.number(),
  lastModified: z.string(),
});

export const StoragePreviewBinaryResponseSchema = z.object({
  type: z.literal('binary'),
  size: z.number(),
  lastModified: z.string(),
});

// Deploy keys response schema
const CloudflareAccountSchema = z.object({
  id: z.string(),
  name: z.string(),
});

export const DeployKeysResponseSchema = z.object({
  githubToken: z.string().optional(),
  cloudflareApiToken: z.string().optional(),
  // null is an explicit clear emitted by the Worker (REQ-AGENT-029 AC2).
  cloudflareAccountId: z.string().nullable().optional(),
  cloudflareAccounts: z.array(CloudflareAccountSchema).optional(),
});

// Onboarding config schema (public endpoint)
export const OnboardingConfigResponseSchema = z.object({
  active: z.boolean(),
  turnstileSiteKey: z.string().nullable(),
});

// Sessions sync fan-out (REQ-STOR-015 AC1).
// Mirrors SyncSessionResult from src/lib/sync-fanout.ts.
export const SessionsSyncResponseSchema = z.object({
  sessions: z.array(
    z.object({
      sessionId: z.string(),
      status: z.union([z.literal('triggered'), z.literal('not-running'), z.literal('failed')]),
      error: z.string().optional(),
    })
  ),
  count: z.number(),
});

// GitHub connect status. Matches GET /api/github/status. When `enabled`
// is false the panel renders nothing; the other fields describe the
// current connection (source = which credential backs it).
export const GithubStatusResponseSchema = z.object({
  customScopesEnabled: z.boolean().optional(),
  enabled: z.boolean(),
  configured: z.boolean().optional(),
  connected: z.boolean(),
  login: z.string().optional(),
  source: z.union([z.literal('app'), z.literal('oauth'), z.literal('pat')]).optional(),
  signInUrl: z.string().optional(),
});

// GET /api/cloudflare/status. `accounts` is surfaced only when connected without a
// selected account (the picker case). Connect is NOT tier-gated, so there is no
// `enabled` flag (unlike GitHub's repo-browser panel).
export const CloudflareStatusResponseSchema = z.object({
  customScopesEnabled: z.boolean().optional(),
  configured: z.boolean(),
  connected: z.boolean(),
  accountId: z.string().optional(),
  source: z.union([z.literal('oauth'), z.literal('pat')]).optional(),
  accounts: z.array(z.object({ id: z.string(), name: z.string() })).optional(),
});

// A single repository from GET /api/github/repos.
const GithubRepoSchema = z.object({
  full_name: z.string(),
  name: z.string(),
  owner: z.string(),
  private: z.boolean(),
  visibility: z.string(),
  default_branch: z.string(),
  updated_at: z.string(),
  pushed_at: z.string().optional(),
  // Optional GitHub KB metadata must not invalidate an otherwise usable page.
  size: z.int().nonnegative().optional().catch(undefined),
});

// Paginated repo listing. Matches GET /api/github/repos?page=N.
export const GithubReposResponseSchema = z.object({
  repos: z.array(GithubRepoSchema),
  page: z.number(),
  hasMore: z.boolean(),
});

// Success body of POST /api/github/clone (200). Non-2xx responses surface as
// ApiError (with .code) via baseFetch; cloneIntoSession maps those to a
// discriminated result rather than validating an error schema here.
export const GithubCloneResponseSchema = z.object({
  status: z.literal('cloned'),
  path: z.string(),
});
