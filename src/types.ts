import type { Container } from '@cloudflare/containers';
import type { OperatorRegistry } from './operators/registry';
import type { OperatorActivity } from './operators/activity';
import type { OperatorDispatcherLoaderBinding, OperatorLoaderBinding } from './operators/loader';
import { z } from 'zod';
import type { PiDefaultSource } from './lib/personal-pi-policy';

/**
 * Cloudflare environment bindings, grouped by deploy mode (ARCH: the flat
 * 39-field interface could not tell a reader which bindings exist in a
 * default, SaaS, or Enterprise deploy). `Env` composes the named sub-shapes
 * below; every member keeps its exact name and optionality, so the composed
 * type is structurally identical to the previous flat interface.
 */

/** Bindings and vars present (or optionally present) in EVERY deploy mode. */
interface CoreEnv {
  // Static assets binding (auto-injected by Cloudflare when [assets] is configured)
  ASSETS: Fetcher;

  // KV namespace for session metadata
  KV: KVNamespace;

  // Historical organization usage and report delivery records
  USAGE_DB: D1Database;

  // Container Durable Object
  CONTAINER: DurableObjectNamespace<Container<Env>>;

  // Timekeeper Durable Object for per-user usage tracking
  TIMEKEEPER?: DurableObjectNamespace;

  // Environment variables
  RESSOURCE_TIER?: string;
  // Only available inside containers (set via envVars)
  R2_BUCKET_NAME?: string;
  R2_ACCOUNT_ID?: string;
  R2_ENDPOINT?: string;

  // Secrets (injected via wrangler secret)
  R2_ACCESS_KEY_ID: string;
  R2_SECRET_ACCESS_KEY: string;

  // Service token email - when using CF Access service tokens, this email is used
  // Default: service-{clientId}@codeflare.local
  SERVICE_TOKEN_EMAIL?: string;
  // Direct service token secret for E2E testing (bypasses CF Access JWT exchange)
  SERVICE_AUTH_SECRET?: string;

  // Cloudflare API token for R2 bucket management
  CLOUDFLARE_API_TOKEN: string;

  // Allowed CORS origins (comma-separated patterns, e.g., ".workers.dev,.example.com")
  ALLOWED_ORIGINS?: string;

  // Configurable log level (debug | info | warn | error)
  LOG_LEVEL?: string;

  // Build-installed coding-agent CLIs, canonical comma-separated AgentType values.
  // Bash is always available and is not listed. Unset preserves the full catalog.
  CODING_AGENTS?: string;

  // Optional worker name override for forks (set via wrangler.toml [vars] or GitHub Actions)
  CLOUDFLARE_WORKER_NAME?: string;

  // Web Push VAPID runtime configuration. The private key is uploaded only as
  // a Worker secret and never exposed to clients.
  VAPID_SUBJECT?: string;
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;

  // Maximum concurrent running sessions per user role
  MAX_SESSIONS_USER?: string;
  MAX_SESSIONS_ADMIN?: string;

  // Bypass all rate limits for stress testing (set to 'active' to enable)
  STRESS_TEST_MODE?: string;

  // Optional AES-256 key (base64) for encrypting KV values at rest.
  // Set via wrangler secret. When absent, credentials stored as plaintext.
  ENCRYPTION_KEY?: string;
}

/** Public-onboarding surface (waitlist landing + transactional email); optional in any mode. */
interface OnboardingEnv {
  // Optional onboarding mode flag: when set to "active",
  // root (/) serves a public waitlist landing page.
  ONBOARDING_LANDING_PAGE?: string;

  // Turnstile secret used to verify waitlist submissions (optional).
  TURNSTILE_SECRET_KEY?: string;

  // Resend API key for transactional emails: welcome, subscription, tier change, access requests (optional).
  RESEND_API_KEY?: string;

  // Optional sender identity for outgoing emails (e.g. "Codeflare <noreply@example.com>").
  RESEND_EMAIL?: string;
}

/** SaaS-mode-only vars: custom login, JIT provisioning, billing. Absent in default and enterprise deploys. */
interface SaasEnv {
  // SaaS mode: custom login page with JIT provisioning and admin approval gate.
  // When 'active', new users are auto-provisioned with 'pending' tier on first login.
  SAAS_MODE?: string;
  // Comma-separated CF Access IdP UUIDs to show on login page alongside social providers.
  // Use for custom OIDC/SAML providers (e.g., Authentik, Okta).
  SAAS_EXTRA_IDPS?: string;

  // Stripe secret key for payment processing (optional, SaaS mode only).
  // Set via wrangler secret. When absent, all plans are free (no billing).
  STRIPE_SECRET_KEY?: string;

  // Stripe webhook signing secret for verifying webhook payloads (optional, SaaS mode only).
  // Set via wrangler secret. Required when STRIPE_SECRET_KEY is set.
  STRIPE_WEBHOOK_SECRET?: string;

  // GitHub OAuth (SaaS mode only - replaces CF Access for authentication)
  // Create an OAuth App at github.com/settings/applications/new
  OAUTH_CLIENT_ID?: string;      // OAuth App client ID (wrangler.toml var, public)
  OAUTH_CLIENT_SECRET?: string;   // OAuth App client secret (wrangler secret)
  OAUTH_JWT_SECRET?: string;             // HMAC-SHA256 signing key for session JWTs (wrangler secret)
}

/** GitHub provider config: App credentials (enterprise/EMU) + host overrides for data-residency tenants. */
interface GithubEnv {
  // GitHub App (enterprise / EMU). When set, the GitHub integration uses the App
  // user-to-server provider (refreshable ~8h tokens, acts AS the user) instead of
  // the OAuth App. Register an INTERNAL GitHub App in the customer's enterprise and
  // install it on the org; we only need the client credentials (no private key —
  // user-to-server tokens only).
  GITHUB_APP_CLIENT_ID?: string;     // GitHub App client ID (wrangler.toml var, public)
  GITHUB_APP_CLIENT_SECRET?: string; // GitHub App client secret (wrangler secret)
  // Optional GitHub host overrides for data-residency (*.ghe.com) tenants.
  // Default to public github.com / api.github.com.
  GITHUB_HOST?: string;       // web host for OAuth authorize/token (default github.com)
  GITHUB_API_HOST?: string;   // REST API host (default api.github.com)
  GITHUB_COPILOT_MCP_HOST?: string; // Copilot remote GitHub MCP host (default api.githubcopilot.com)
}

/** Enterprise-mode-only bindings: AI Gateway routing + strict-egress transport (AD86). */
interface EnterpriseEnv {
  /** Operator control-plane storage; routes remain unavailable outside enterprise mode. */
  OPERATOR_REGISTRY?: DurableObjectNamespace<OperatorRegistry>;
  /** Durable activity owner; never exposed as a child Worker capability. */
  OPERATOR_ACTIVITY?: DurableObjectNamespace<OperatorActivity>;
  /** Installer-owned fixed dev/Integration/production HTTPS origins; never PR input. */
  OPERATOR_REVIEW_ORIGINS?: string;
  /** Exact maintained Codeflare reusable workflow commit, unavailable until published. */
  OPERATOR_REVIEW_EXECUTABLE_SHA?: string;
  /** Fresh private Worker constructor; children receive only explicit bindings. */
  LOADER?: OperatorLoaderBinding & OperatorDispatcherLoaderBinding;
  // Enterprise mode: when 'active', codeflare is deployed inside a customer's
  // own Cloudflare account. All users resolve to unlimited tier + advanced mode,
  // the agent set is restricted to the enterprise allowlist, and LLM traffic is
  // routed through the customer's AI Gateway. Off by default (undefined ⇒ all
  // existing code paths unchanged).
  ENTERPRISE_MODE?: string;
  // AI Gateway base URL the LlmInterceptor WorkerEntrypoint forwards to
  // (enterprise only). Set via wrangler secret. Held in the Worker/interceptor
  // env only — never injected into the container (the container reaches the
  // gateway via platform outbound-HTTPS interception, not a URL).
  AIG_GATEWAY_URL?: string;
  // Gateway name required when AIG_GATEWAY_URL uses the account API base form.
  AIG_GATEWAY_ID?: string;
  // AI Gateway token the interceptor sends as a standard `Authorization: Bearer`
  // header on the REST API (enterprise only; AD74). Set via wrangler secret.
  // Never exposed to the container.
  AIG_TOKEN?: string;
  // REQ-ENTERPRISE-016: Workers VPC network Fetcher binding ([[vpc_networks]],
  // network_id "cf1:network") the EgressController forwards through when strict
  // Gateway egress is ON. Optional — the binding is committed commented-out and
  // is undefined at runtime until Cloudflare Mesh is provisioned, so strict-ON
  // paths fail closed (503) rather than falling back to global fetch.
  EGRESS?: Fetcher;
}

export interface Env extends CoreEnv, OnboardingEnv, SaasEnv, GithubEnv, EnterpriseEnv {}

/**
 * Possible user roles within the application
 */
export type UserRole = 'admin' | 'user';

/**
 * User extracted from Cloudflare Access JWT
 */
export interface AccessUser {
  email: string;
  authenticated: boolean;
  role?: UserRole;
  accessTier?: AccessTier;
  subscriptionTier?: SubscriptionTier;
  subscribedMode?: 'default' | 'advanced';
  billingStatus?: BillingStatus;
  billingPeriodEnd?: string;
}

/**
 * Session metadata stored in KV
 */
const TerminalModeSchema = z.enum(['classic', 'herdr']);
export type TerminalMode = z.infer<typeof TerminalModeSchema>;

export function resolveTerminalMode(value: unknown): TerminalMode {
  return value === 'herdr' ? 'herdr' : 'classic';
}

export interface Session {
  id: string;
  name: string;
  userId: string;
  createdAt: string;
  lastAccessedAt: string;
  status?: 'stopped' | 'starting' | 'running' | 'unreachable' | 'stopping';
  lastStatusCheck?: number;
  lastStartedAt?: string;
  lastActiveAt?: string;
  agentType?: AgentType;
  workspace?: SessionWorkspace;
  /** Immutable terminal ownership stamped by the Worker at creation. */
  terminalMode?: TerminalMode;
  /** Runtime Browser IDE readiness mirrored into KV list metadata. */
  editorReady?: boolean;
  /** Latest bounded Browser IDE warm-up exhausted; cleared on retry/readiness. */
  editorReadyError?: boolean;
  tabConfig?: TabConfig[];
  /** REQ-GITHUB-004: GitHub repo to clone into the workspace at container start. */
  clone?: { repo: string; ref?: string };
  /** REQ-GITHUB-015: repositories present in the session workspace, restored on resume. */
  clones?: { repo: string; ref?: string }[];
  metrics?: {
    cpu?: string;
    mem?: string;
    hdd?: string;
    syncStatus?: string;
    updatedAt?: string;
  };
}

/**
 * Supported agent types for multi-agent sessions
 */
export const AgentTypeSchema = z.enum(['claude-code', 'codex', 'copilot', 'antigravity', 'opencode', 'pi', 'bash']);
export type AgentType = z.infer<typeof AgentTypeSchema>;

export const SessionModeSchema = z.enum(['default', 'advanced']);
export type SessionMode = z.infer<typeof SessionModeSchema>;

export const ManagedResourcePolicySchema = z.enum(['mutable', 'immutable', 'exclusive']);
export type ManagedResourcePolicy = z.infer<typeof ManagedResourcePolicySchema>;

export const SessionWorkspaceSchema = z.enum(['terminal', 'vscode']);
export type SessionWorkspace = z.infer<typeof SessionWorkspaceSchema>;

export const PiSurfaceSchema = z.enum(['chat', 'terminal']);
export type PiSurface = z.infer<typeof PiSurfaceSchema>;

export function resolveSessionWorkspace(value: unknown): SessionWorkspace {
  const parsed = SessionWorkspaceSchema.safeParse(value);
  return parsed.success ? parsed.data : 'terminal';
}

export const AccessTierSchema = z.enum(['pending', 'standard', 'advanced', 'blocked']);
export type AccessTier = z.infer<typeof AccessTierSchema>;

const BillingStatusSchema = z.enum(['active', 'trialing', 'past_due', 'canceled']);
export type BillingStatus = z.infer<typeof BillingStatusSchema>;

export const BILLING_STATUS = {
  ACTIVE: 'active',
  TRIALING: 'trialing',
  PAST_DUE: 'past_due',
  CANCELED: 'canceled',
} as const satisfies Record<string, BillingStatus>;

export const SubscriptionTierSchema = z.enum([
  'blocked', 'pending', 'free', 'trial', 'standard', 'advanced', 'max', 'unlimited',
]);
export type SubscriptionTier = z.infer<typeof SubscriptionTierSchema>;

/**
 * Configuration for a single subscription tier.
 * Stored as part of the tiers:config KV value.
 */
export interface SubscriptionTierConfig {
  id: SubscriptionTier | string;
  displayName: string;
  monthlySeconds: number | null; // null = unlimited
  maxSessions: number;
  sessionModes: SessionMode[];
  canLogin: boolean;
  order: number;
  isDefault: boolean;
  priceMonthly: number | null; // cents, null = not purchasable
  trialQuotaHours: number; // hours of free usage before billing, 0 = no trial
  maxStorageBytes?: number | null; // null/undefined = unlimited
  description: string;
  advancedPriceMonthly?: number | null; // cents, higher price for advanced mode
  stripePriceId?: string | null; // Stripe price ID for standard mode
  stripeAdvancedPriceId?: string | null; // Stripe price ID for advanced/pro mode
}

/**
 * Usage record stored at timekeeper:{bucketName} in KV.
 * Written by Timekeeper DO alarm handler.
 */
const UsageRecordSchema = z.object({
  today: z.object({ date: z.string(), seconds: z.number().min(0) }),
  thisWeek: z.object({ weekStart: z.string(), seconds: z.number().min(0) }),
  thisMonth: z.object({ month: z.string(), seconds: z.number().min(0) }),
  thisYear: z.object({ year: z.string(), seconds: z.number().min(0) }),
  allTime: z.object({ seconds: z.number().min(0) }),
  lastUpdatedAt: z.string(),
});
export type UsageRecord = z.infer<typeof UsageRecordSchema>;


/**
 * Configuration for a single terminal tab
 */
export interface TabConfig {
  id: string;        // internal outer terminal ID "1"
  command: string;   // Shell command or empty for bash
  label: string;     // Display label
}

/**
 * User preferences persisted across sessions
 */
/** Legacy minute values remain readable; new selections use SleepAfterOptions. */
export type SleepAfterOption = '15m' | '30m' | '1h' | '2h' | '4h' | '8h' | '12h';
export const SleepAfterOptions: SleepAfterOption[] = ['1h', '2h', '4h', '8h', '12h'];

export interface UserPreferences {
  lastAgentType?: AgentType;
  /** Opt in future Terminal sessions to Herdr; absence is classic. */
  herdrEnabled?: boolean;
  workspaceSyncEnabled?: boolean;
  fastStartEnabled?: boolean;
  showTips?: boolean;
  /** Stamped only on an explicit dashboard tips choice. */
  tipsRevision?: number;
  sessionMode?: SessionMode;
  defaultWorkspace?: SessionWorkspace;
  defaultPiSurface?: PiSurface;
  sleepAfter?: SleepAfterOption;
  /** REQ-MEM-001 AC4: user's IANA timezone, captured from the browser. */
  userTimezone?: string;
  /** REQ-AGENT-049: hash of last applied preseed content, for auto-upgrade detection. */
  lastPreseedHash?: string;
  /** Selection/schema identity paired with lastPreseedHash; absence forces one full baked reconcile. */
  lastPreseedProjectionIdentity?: string;
  /** Automatic targets that may have written R2 objects before applied publication. */
  managedEnvironmentReconciliation?: {
    targets: Array<{
      digest: string;
      sequence: number;
      mode: SessionMode;
      /** Absent only on legacy pending targets, which remain retryable and force a full pass. */
      projectionIdentity?: string;
    }>;
  };
  /** Last verified managed release fully reconciled into this user's bucket. */
  managedEnvironmentApplied?: {
    digest: string;
    /** SHA-256 of the exact Worker-synthesized managed-extensions.json bytes; absent on pre-upgrade stamps. */
    managedExtensionsDigest?: string;
    sequence: number;
    mode: SessionMode;
    /** Reconciliation schema and canonical selected-agent set; absent on legacy stamps. */
    projectionIdentity?: string;
    resourcePolicy?: ManagedResourcePolicy;
    managedPathsDigest?: string;
    appliedAt: string;
  };
  /**
   * REQ-ENTERPRISE-020: DEPRECATED legacy per-bucket R2 encryption regime marker.
   * Superseded by the `r2-regime:<bucket>` state object (src/lib/r2-regime-state.ts), which a
   * single boolean cannot replace (it cannot describe a partially in-place-migrated bucket).
   * Still READ as a one-way fallback: a pre-state-object bucket that was migrated under this
   * boolean (`'plain'`) is honored by getRegimeState() so its objects aren't misread as SSE-C.
   * No longer WRITTEN. Do not add new readers — use getRegimeState()/isR2SseDisabledForBucket().
   */
  r2SseRegime?: 'sse-c' | 'plain';
  /**
   * REQ-STOR-009: set once getting-started docs have been confirmed seeded into
   * the bucket. Until it is true, every session start re-attempts the (idempotent)
   * seed, so a cold-bucket failure self-heals instead of leaving docs permanently
   * missing. Once set, user deletions of the starter docs are respected.
   */
  gettingStartedSeeded?: boolean;
}

/**
 * User-scoped LLM API keys stored in KV
 */
export interface LlmKeys {
  openaiApiKey?: string;
  geminiApiKey?: string;
}

/**
 * User-scoped deploy credentials stored in KV
 */
export interface DeployKeys {
  /**
   * GitHub token. `null` is an explicit clear that must propagate to the
   * container DO (REQ-AGENT-029 AC2) - a missing field is "no change", a
   * `null` field revokes the previously-injected value. Distinguish the two.
   */
  githubToken?: string | null;
  /**
   * How `githubToken` was obtained. `'pat'` = manually pasted fine-grained PAT;
   * `'oauth'` = OAuth App token; `'app'` = GitHub App user-to-server token.
   * Drives the refresh and revoke paths. `null`/absent ⇒ `'pat'`.
   */
  githubTokenSource?: 'app' | 'oauth' | 'pat' | null;
  /** Refresh token for an expiring GitHub App or OAuth App grant. */
  githubRefreshToken?: string | null;
  /** Epoch ms when the GitHub App or OAuth App access token expires. */
  githubTokenExpiresAt?: number | null;
  /** Connected GitHub login (handle) for display. Never a secret. */
  githubLogin?: string | null;
  /** Cloudflare API token. `null` clears (see githubToken). */
  cloudflareApiToken?: string | null;
  /** Cloudflare account ID. `null` clears (see githubToken). */
  cloudflareAccountId?: string | null;
  /**
   * How `cloudflareApiToken` was obtained. `'pat'` = manually pasted API token
   * (legacy); `'oauth'` = Connect-to-Cloudflare OAuth token (refreshable via
   * `offline_access`). Drives the refresh + revoke paths. `null`/absent ⇒ `'pat'`.
   */
  cloudflareTokenSource?: 'oauth' | 'pat' | null;
  /** Cloudflare OAuth refresh token (source `'oauth'` only). */
  cloudflareRefreshToken?: string | null;
  /** Epoch ms when `cloudflareApiToken` expires (source `'oauth'` only). */
  cloudflareTokenExpiresAt?: number | null;
}

/**
 * R2 connection config (account ID + S3 endpoint) resolved from the Worker env.
 * Named to cut the repeated inline `{ accountId; endpoint }` shape across the
 * container-config payload and the R2 helpers.
 */
export interface R2ConnectionConfig {
  accountId: string;
  endpoint: string;
}

/**
 * Scoped R2 access credentials minted per user/bucket. Named to cut the
 * repeated inline `{ accessKeyId; secretAccessKey }` shape.
 */
interface ScopedR2Creds {
  accessKeyId: string;
  secretAccessKey: string;
}

/**
 * Grouped parameters for container DO initialization (buildSetBucketNameBody + configureContainerDO).
 */
export interface ContainerConfigPayload {
  bucketName: string;
  sessionId: string;
  userEmail: string;
  scopedCreds: ScopedR2Creds;
  r2Config: R2ConnectionConfig;
  tabConfig: TabConfig[];
  terminalMode: TerminalMode;
  workspaceSyncEnabled: boolean;
  syncPolicyMode?: import('./lib/sync-policy').SyncPolicyMode;
  fastStartEnabled: boolean;
  sessionMode: string;
  sessionWorkspace: SessionWorkspace;
  surface?: PiSurface;
  sleepAfter?: string;
  encryptionKey?: string;
  /** REQ-ENTERPRISE-018: Governed Mode — this bucket's effective R2 SSE-C-disabled
   * regime, resolved by ensureBucketAndSeed after migration. Forwarded to the
   * container so entrypoint.sh drops SSE-C from rclone.conf and enables checksums. */
  r2SseDisabled?: boolean;
  /** True only when this bucket has fully applied the active verified managed release. */
  remoteCurationActive?: boolean;
  /** Digest that identifies the applied signed managed release. */
  remoteCurationReleaseDigest?: string;
  /** SHA-256 of the exact managed-extensions.json bytes synthesized by the Worker. */
  remoteCurationManifestDigest?: string;
  /** Worker-owned managed-resource persistence mode; always explicit across the internal boundary. */
  managedResourcePolicy: ManagedResourcePolicy;
  /** Applied canonical managed-path object digest required only for protected resource modes. */
  managedResourcePathsDigest?: string;
  llmKeys?: LlmKeys;
  deployKeys?: DeployKeys;
  /** Resolve the expiring OAuth App grant only after a fresh start is claimed. */
  resolveGithubOAuthOnStart?: boolean;
  /** REQ-AGENT-240 AC1/4/5: transient owner OAuth selection, independent of Browser Run. */
  cloudflareOauthAccountId?: string | null;
  /** REQ-ENTERPRISE-004: the user's matched Access groups, one cf-aig-metadata tag per group. */
  userGroups?: string[];
  /** REQ-ENTERPRISE-005 (revised): the full dynamic-route catalog (Pi models.json lists all). */
  routeCatalog?: string[];
  allowPersonalPiProviders?: boolean;
  piDefaultSource?: PiDefaultSource;
  /** REQ-ENTERPRISE-005 (revised): the resolved default route (Copilot model + Pi default model). */
  defaultRoute?: string;
  /** REQ-ENTERPRISE-005 (revised): the default route's reasoning grade (Pi defaultThinkingLevel). */
  defaultReasoning?: string;
  /** REQ-ENTERPRISE-012: per-route context window (route name -> tokens) for Pi models.json. */
  routeContextWindows?: Record<string, number>;
  /** Canonical reasoning levels supported by each allowed model's active profile; [] means provider-default. */
  routeReasoningLevels?: Record<string, string[]>;
  /** Safe administrator labels keyed by opaque model handle. */
  modelDisplayNames?: Record<string, string>;
  /** Authorized native handles supporting block-level Anthropic prompt caching. */
  promptCacheTargets?: string[];
  /** REQ-MEM-001 AC4: user's IANA timezone forwarded to the container. */
  userTimezone?: string;
  /** REQ-GITHUB-004: one-shot GitHub clone directive forwarded to the container. */
  gitCloneRepo?: string;
  gitCloneRef?: string;
  /** REQ-GITHUB-015 AC4: encoded `repo[#ref]` list restored at container start. */
  gitCloneTargets?: string;
}

interface StorageObject {
  key: string;
  size: number;
  lastModified: string;
  etag?: string;
}

export interface StorageListResult {
  objects: StorageObject[];
  prefixes: string[];
  isTruncated: boolean;
  nextContinuationToken?: string;
}
