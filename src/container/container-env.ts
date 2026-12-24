/**
 * container-env — Environment variable construction and bucket-name management.
 *
 * Extracted from Container DO (index.ts) to reduce file size.
 * All functions receive explicit state/context parameters instead of `this`.
 */
import { parseStoredSyncPolicyMode, type SyncPolicyMode } from '../lib/sync-policy';
import type { Env, ManagedResourcePolicy, SessionWorkspace, TabConfig, TerminalMode } from '../types';
import type { OperatorContainerProfile } from './operator-context';
import type { PiDefaultSource } from '../lib/personal-pi-policy';
import { TERMINAL_SERVER_PORT, ENTERPRISE_GH_TOKEN_PLACEHOLDER, ENTERPRISE_R2_KEY_PLACEHOLDER,
  ENTERPRISE_BROWSER_TOKEN_PLACEHOLDER, SESSION_ID_PATTERN } from '../lib/constants';
import { getR2Config } from '../lib/r2-config';
import { toErrorMessage } from '../lib/error-types';
import { createLogger } from '../lib/logger';
import { isEnterpriseMode } from '../lib/subscription';

const logger = createLogger('container-env');

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Mutable state fields that updateEnvVars / setBucketName need to read/write. */
export interface ContainerEnvState {
  _bucketName: string | null;
  _r2AccountId: string | null;
  _r2Endpoint: string | null;
  _r2AccessKeyId: string | null;
  _r2SecretAccessKey: string | null;
  /** REQ-ENTERPRISE-016: strict Gateway egress active — emit placeholder R2 creds (worker re-signs). Optional: undefined ⇒ real key (non-enterprise / strict-off). */
  _strictEgress?: boolean;
  /** REQ-ENTERPRISE-018: Governed Mode — this bucket's R2 SSE-C is disabled. Emits R2_SSE_DISABLED so entrypoint.sh drops SSE-C from rclone.conf + enables checksums. */
  _r2SseDisabled?: boolean;
  _remoteCurationActive?: boolean;
  /** Administrator-owned non-secret portal endpoints; OAuth credentials stay with each owner. */
  _mcpPortals?: Array<{ name: string; url: string }>;
  _remoteCurationReleaseDigest?: string | null;
  _remoteCurationManifestDigest?: string | null;
  _managedResourcePolicy?: ManagedResourcePolicy;
  _managedResourcePathsDigest?: string | null;
  _workspaceSyncEnabled: boolean;
  _syncPolicyMode?: SyncPolicyMode;
  _fastStartEnabled: boolean;
  _tabConfig: TabConfig[] | null;
  _openaiApiKey: string | null;
  _geminiApiKey: string | null;
  _githubToken: string | null;
  _cloudflareApiToken: string | null;
  _cloudflareAccountId: string | null;
  /** REQ-AGENT-240 AC1/4: non-secret owner selection, held only for startup. */
  _cloudflareOauthAccountId: string | null;
  _encryptionKey: string | null;
  _sessionMode: string;
  _sessionWorkspace: SessionWorkspace;
  _terminalMode: TerminalMode;
  _containerAuthToken: string | null;
  _sessionId: string | null;
  _userEmail: string | null;
  /** REQ-ENTERPRISE-004: matches from the configured user-access list, one metadata tag per group. */
  _userGroups: string[];
  /** REQ-ENTERPRISE-005 (revised): the full dynamic-route catalog (Pi models.json lists all). */
  _routeCatalog: string[];
  _allowPersonalPiProviders?: boolean;
  _piDefaultSource?: PiDefaultSource;
  /** REQ-ENTERPRISE-005 (revised): the resolved default route (Copilot model + Pi default model). */
  _defaultRoute: string | null;
  /** REQ-ENTERPRISE-005 (revised): the default route's reasoning grade (Pi defaultThinkingLevel). */
  _defaultReasoning: string | null;
  /** REQ-ENTERPRISE-012: per-route context window (route name -> tokens) for Pi models.json. */
  _routeContextWindows: Record<string, number>;
  /** Active profile-supported canonical levels for each allowed route. */
  _routeReasoningLevels: Record<string, string[]>;
  /** Safe administrator labels keyed by opaque native handle. */
  _modelDisplayNames: Record<string, string>;
  /** Worker-authorized opaque Runtime handles; omitted legacy state means none. */
  _promptCacheTargets?: string[];
  /** REQ-MEM-001 AC4: user's IANA timezone (e.g. "Europe/Zurich"). */
  _userTimezone: string | null;
  /** REQ-GITHUB-004: GitHub repo (owner/name) to clone at container start. */
  _gitCloneRepo: string | null;
  /** REQ-GITHUB-004: optional branch/tag ref for the clone. */
  _gitCloneRef: string | null;
  /** Parent-persisted non-secret restrictions; presence selects the restricted startup lane. */
  _operatorContainerProfile?: OperatorContainerProfile;
  _operatorPackageResources?: import('../operators/package-resources').OperatorPackageResourceProjection;
  _operatorAttachments?: import('../operators/attachments').OperatorAttachmentProjection;
  /** REQ-GITHUB-015 AC4: encoded `repo[#ref]` list of every tracked repository. */
  _gitCloneTargets?: string | null;
}

/** Fields sent in the setBucketName body that may need updating on restart. */
interface RestartPrefsInput {
  sessionId?: string;
  userEmail?: string;
  userGroups?: string[];
  routeCatalog?: string[];
  allowPersonalPiProviders?: boolean;
  piDefaultSource?: PiDefaultSource;
  defaultRoute?: string;
  defaultReasoning?: string;
  routeContextWindows?: Record<string, number>;
  routeReasoningLevels?: Record<string, string[]>;
  modelDisplayNames?: Record<string, string>;
  promptCacheTargets?: string[];
  workspaceSyncEnabled?: boolean;
  syncPolicyMode?: SyncPolicyMode;
  fastStartEnabled?: boolean;
  tabConfig?: TabConfig[];
  openaiApiKey?: string | null;
  geminiApiKey?: string | null;
  // null is an explicit clear that must propagate to revoke the value (REQ-AGENT-029 AC2).
  githubToken?: string | null;
  cloudflareApiToken?: string | null;
  cloudflareAccountId?: string | null;
  cloudflareOauthAccountId?: string | null;
  encryptionKey?: string;
  /** REQ-ENTERPRISE-018: Governed Mode regime, re-sent each start (read fresh from the bucket marker). */
  r2SseDisabled?: boolean;
  remoteCurationActive?: boolean;
  remoteCurationReleaseDigest?: string | null;
  remoteCurationManifestDigest?: string | null;
  managedResourcePolicy?: ManagedResourcePolicy;
  managedResourcePathsDigest?: string | null;
  sessionMode?: string;
  sessionWorkspace?: SessionWorkspace;
  terminalMode?: TerminalMode;
  /** REQ-MEM-001 AC4: user's IANA timezone. Updated on subsequent DO wakes
   * when preferences.userTimezone changes between sessions. */
  userTimezone?: string;
  /** REQ-GITHUB-004: GitHub repo (owner/name) to clone at container start. */
  gitCloneRepo?: string;
  /** REQ-GITHUB-004: optional branch/tag ref for the clone. */
  gitCloneRef?: string;
  /** REQ-GITHUB-015 AC4: encoded `repo[#ref]` list of every tracked repository. */
  gitCloneTargets?: string;
}

export interface SetBucketNameCreds {
  sessionId?: string;
  userEmail?: string;
  userGroups?: string[];
  routeCatalog?: string[];
  allowPersonalPiProviders?: boolean;
  piDefaultSource?: PiDefaultSource;
  defaultRoute?: string;
  defaultReasoning?: string;
  routeContextWindows?: Record<string, number>;
  routeReasoningLevels?: Record<string, string[]>;
  modelDisplayNames?: Record<string, string>;
  promptCacheTargets?: string[];
  r2AccessKeyId?: string;
  r2SecretAccessKey?: string;
  r2AccountId?: string;
  r2Endpoint?: string;
  workspaceSyncEnabled?: boolean;
  syncPolicyMode?: SyncPolicyMode;
  fastStartEnabled?: boolean;
  tabConfig?: TabConfig[];
  openaiApiKey?: string | null;
  geminiApiKey?: string | null;
  // null is an explicit clear that must propagate to revoke the value (REQ-AGENT-029 AC2).
  githubToken?: string | null;
  cloudflareApiToken?: string | null;
  cloudflareAccountId?: string | null;
  cloudflareOauthAccountId?: string | null;
  encryptionKey?: string;
  /** REQ-ENTERPRISE-018: Governed Mode regime forwarded from /start. */
  r2SseDisabled?: boolean;
  remoteCurationActive?: boolean;
  remoteCurationReleaseDigest?: string | null;
  remoteCurationManifestDigest?: string | null;
  managedResourcePolicy?: ManagedResourcePolicy;
  managedResourcePathsDigest?: string | null;
  sessionMode?: string;
  sessionWorkspace?: SessionWorkspace;
  terminalMode?: TerminalMode;
  /** REQ-MEM-001 AC4: user's IANA timezone forwarded from /start. */
  userTimezone?: string;
  /** REQ-GITHUB-004: GitHub repo (owner/name) to clone at container start. */
  gitCloneRepo?: string;
  /** REQ-GITHUB-004: optional branch/tag ref for the clone. */
  gitCloneRef?: string;
  /** REQ-GITHUB-015 AC4: encoded `repo[#ref]` list of every tracked repository. */
  gitCloneTargets?: string;
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

/**
 * Validate setBucketName input fields.
 * Returns an error message string if validation fails, or null if valid.
 */
export function validateBucketNameInput(input: {
  bucketName: unknown;
  sessionId?: unknown;
  r2AccessKeyId?: unknown;
  r2SecretAccessKey?: unknown;
  r2AccountId?: unknown;
  r2Endpoint?: unknown;
  workspaceSyncEnabled?: unknown;
  syncPolicyMode?: unknown;
  fastStartEnabled?: unknown;
  sessionMode?: unknown;
  sessionWorkspace?: unknown;
  terminalMode?: unknown;
  routeReasoningLevels?: unknown;
  modelDisplayNames?: unknown;
  promptCacheTargets?: unknown;
  piDefaultSource?: unknown;
}): string | null {
  const { bucketName, sessionId, r2AccessKeyId, r2SecretAccessKey, r2AccountId, r2Endpoint, workspaceSyncEnabled, fastStartEnabled, sessionMode, sessionWorkspace, terminalMode, routeReasoningLevels, modelDisplayNames } = input;

  if (typeof bucketName !== 'string' || bucketName.trim() === '') {
    return 'bucketName must be a non-empty string';
  }
  if (sessionId !== undefined && (typeof sessionId !== 'string' || !SESSION_ID_PATTERN.test(sessionId))) {
    return 'sessionId must be 8-24 lowercase alphanumeric characters when provided';
  }
  if (r2AccessKeyId !== undefined && (typeof r2AccessKeyId !== 'string' || r2AccessKeyId.trim() === '')) {
    return 'r2AccessKeyId must be a non-empty string when provided';
  }
  if (r2SecretAccessKey !== undefined && (typeof r2SecretAccessKey !== 'string' || r2SecretAccessKey.trim() === '')) {
    return 'r2SecretAccessKey must be a non-empty string when provided';
  }
  if ((r2AccessKeyId === undefined) !== (r2SecretAccessKey === undefined)) {
    return 'r2AccessKeyId and r2SecretAccessKey must be provided together';
  }
  if (input.syncPolicyMode !== undefined && input.syncPolicyMode !== 'exclude' && input.syncPolicyMode !== 'include') {
    return 'syncPolicyMode must be exclude or include when provided';
  }
  if (workspaceSyncEnabled !== undefined && typeof workspaceSyncEnabled !== 'boolean') {
    return 'workspaceSyncEnabled must be a boolean when provided';
  }
  if (fastStartEnabled !== undefined && typeof fastStartEnabled !== 'boolean') {
    return 'fastStartEnabled must be a boolean when provided';
  }
  if (sessionMode !== undefined && typeof sessionMode !== 'string') {
    return 'sessionMode must be a string when provided';
  }
  if (sessionWorkspace !== undefined && sessionWorkspace !== 'terminal' && sessionWorkspace !== 'vscode') {
    return 'sessionWorkspace must be terminal or vscode when provided';
  }
  if (terminalMode !== undefined && terminalMode !== 'classic' && terminalMode !== 'herdr') {
    return 'terminalMode must be classic or herdr when provided';
  }
  if (r2AccountId !== undefined && (typeof r2AccountId !== 'string' || r2AccountId.trim() === '')) {
    return 'r2AccountId must be a non-empty string when provided';
  }
  if (r2Endpoint !== undefined) {
    if (typeof r2Endpoint !== 'string' || r2Endpoint.trim() === '') {
      return 'r2Endpoint must be a non-empty string when provided';
    }
    try {
      new URL(r2Endpoint);
    } catch {
      return 'r2Endpoint must be a valid URL';
    }
  }
  if (input.piDefaultSource !== undefined && input.piDefaultSource !== 'managed' && input.piDefaultSource !== 'pi-native') {
    return 'piDefaultSource must be managed or pi-native when provided';
  }
  if (routeReasoningLevels !== undefined) {
    if (!routeReasoningLevels || typeof routeReasoningLevels !== 'object' || Array.isArray(routeReasoningLevels)) return 'routeReasoningLevels must be an object';
    const canonical = new Set(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
    for (const [route, levels] of Object.entries(routeReasoningLevels as Record<string, unknown>)) {
      if (!route || route.length > 256 || route.includes('/') || !Array.isArray(levels) || levels.length > canonical.size
        || levels.some((level) => typeof level !== 'string' || !canonical.has(level)) || new Set(levels).size !== levels.length) {
        return 'routeReasoningLevels contains an invalid route or level';
      }
    }
  }
  if (modelDisplayNames !== undefined) {
    if (!modelDisplayNames || typeof modelDisplayNames !== 'object' || Array.isArray(modelDisplayNames)) return 'modelDisplayNames must be an object';
    for (const [handle, label] of Object.entries(modelDisplayNames as Record<string, unknown>)) {
      if (!/^cf-native-[0-9a-f-]{36}$/i.test(handle) || typeof label !== 'string' || !label.trim() || label.length > 128) return 'modelDisplayNames contains an invalid handle or label';
    }
  }
  if (input.promptCacheTargets !== undefined) {
    const handles = input.promptCacheTargets;
    if (!Array.isArray(handles) || handles.length > 64 || new Set(handles).size !== handles.length
      || handles.some((handle) => typeof handle !== 'string' || !/^cf-native-[0-9a-f-]{36}$/i.test(handle))) return 'promptCacheTargets contains invalid native handles';
  }
  return null;
}

/**
 * Normalize an IANA timezone identifier. Returns the trimmed value if it
 * matches the IANA shape (starts with letter, contains letters/digits/`+_-/`,
 * <= 64 chars), or undefined for anything else. The DO is the trust boundary
 * for this field - the Worker forwards browser-detected strings via
 * SetBucketNameBodySchema which is `z.string().optional()` without shape
 * checks, so a malformed value (path-traversal, junk) would otherwise reach
 * storage + the env var + entrypoint.sh symlink path.
 */
function normalizeIanaTz(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  const trimmed = v.trim();
  return /^[A-Za-z][A-Za-z0-9+_/-]{0,63}$/.test(trimmed) ? trimmed : undefined;
}

function setManagedResourceIdentity(
  state: ContainerEnvState,
  policy: ManagedResourcePolicy,
  pathsDigest: string | null | undefined,
): boolean {
  const protectedResources = policy !== 'mutable';
  if (protectedResources && (
    !/^[0-9a-f]{64}$/.test(state._remoteCurationReleaseDigest ?? '')
    || !/^[0-9a-f]{64}$/.test(pathsDigest ?? '')
  )) {
    throw new Error('Protected managed-resource identity is incomplete');
  }
  if (!protectedResources && pathsDigest != null) {
    throw new Error('Mutable managed-resource identity must be empty');
  }
  const nextPathsDigest = protectedResources ? pathsDigest! : null;
  const changed = policy !== (state._managedResourcePolicy ?? 'mutable')
    || nextPathsDigest !== (state._managedResourcePathsDigest ?? null);
  state._managedResourcePolicy = policy;
  state._managedResourcePathsDigest = nextPathsDigest;
  return changed;
}

// ---------------------------------------------------------------------------
// Env-var construction
// ---------------------------------------------------------------------------

/**
 * Build the envVars record from the current container state.
 * Returns a new object (never mutates the input state).
 */
export function buildEnvVars(
  state: Readonly<ContainerEnvState>,
  env: Env,
): Record<string, string> {
  const bucketName = state._bucketName || 'unknown-bucket';
  const operatorProfile = state._operatorContainerProfile;
  const restrictedOperator = operatorProfile !== undefined;
  // Strict Gateway egress (REQ-ENTERPRISE-016): the real R2 key must NEVER enter the
  // container — emit a non-secret placeholder so rclone runs in signed mode while the
  // EgressController strips it and re-signs with the Worker-held user-scoped key at the R2 boundary
  // (egress-controller.ts). Direct storage uses only a complete session-scoped
  // pair. Missing credentials leave sync unavailable, never deployment-scoped.
  const { _r2AccessKeyId: scopedAccessKeyId, _r2SecretAccessKey: scopedSecretAccessKey } = state;
  const mediatedR2 = state._strictEgress || restrictedOperator;
  const [accessKeyId, secretAccessKey] = mediatedR2
    ? [ENTERPRISE_R2_KEY_PLACEHOLDER, ENTERPRISE_R2_KEY_PLACEHOLDER]
    : scopedAccessKeyId && scopedSecretAccessKey ? [scopedAccessKeyId, scopedSecretAccessKey] : ['', ''];
  const accountId = state._r2AccountId || env.R2_ACCOUNT_ID || '';
  const endpoint = state._r2Endpoint || env.R2_ENDPOINT || '';

  logger.info('R2 credentials configured', {
    bucketName,
    hasAccessKey: !!accessKeyId,
    hasSecretKey: !!secretAccessKey,
    hasAccountId: !!accountId,
    hasEndpoint: !!endpoint,
    workspaceSyncEnabled: state._workspaceSyncEnabled,
  });

  return {
    // R2 credentials. The AWS_*-named duplicates are NOT emitted in any mode: rclone reads
    // its creds from rclone.conf (built from R2_* via entrypoint.sh), so the AWS_* names had
    // no consumer; their only effect was surfacing Pi's built-in amazon-bedrock provider in
    // /model (Pi auths it from the AWS env). Dropped everywhere — R2_* below are authoritative.
    // R2 configuration
    R2_ACCESS_KEY_ID: accessKeyId,
    R2_SECRET_ACCESS_KEY: secretAccessKey,
    R2_ACCOUNT_ID: accountId,
    R2_BUCKET_NAME: bucketName,
    R2_ENDPOINT: endpoint,
    ...(env.RESSOURCE_TIER && { RESSOURCE_TIER: env.RESSOURCE_TIER }),
    WORKSPACE_SYNC_ENABLED: !restrictedOperator && state._workspaceSyncEnabled ? 'true' : 'false',
    FAST_CLI_START: state._fastStartEnabled ? 'true' : 'false',
    SYNC_MODE: !restrictedOperator && state._workspaceSyncEnabled ? 'full' : 'none',
    SYNC_POLICY_MODE: parseStoredSyncPolicyMode(state._syncPolicyMode),
    ...(operatorProfile && {
      CODEFLARE_OPERATOR_SESSION: 'true',
      ...(state._operatorPackageResources && {
        CODEFLARE_OPERATOR_PACKAGE_RESOURCES: JSON.stringify(state._operatorPackageResources),
      }),
      ...(state._operatorAttachments && {
        CODEFLARE_OPERATOR_ATTACHMENTS: JSON.stringify(state._operatorAttachments),
      }),
      CODEFLARE_OPERATOR_PI_CONFIG: JSON.stringify({ schemaVersion: 1,
        activityId: operatorProfile.activityId, sessionId: operatorProfile.sessionId,
        root: `/home/user/.codeflare/operators/${operatorProfile.activityId}`,
        profile: operatorProfile.piProfile.initialization
          ? { provider: operatorProfile.piProfile.provider, model: operatorProfile.piProfile.model,
            ...(operatorProfile.piProfile.source === 'pi-native' ? { source: 'pi-native',
              api: operatorProfile.piProfile.api, authBinding: operatorProfile.piProfile.authBinding } : {}),
            thinkingLevel: operatorProfile.piProfile.thinkingLevel,
            systemPrompt: operatorProfile.piProfile.systemPrompt, tools: operatorProfile.piProfile.tools }
          : operatorProfile.piProfile,
        ...(operatorProfile.piProfile.initialization ? { mode: 'isolated',
          initialization: operatorProfile.piProfile.initialization, deadline: operatorProfile.deadline } : {}) }),
      CODEFLARE_OPERATOR_SYNC_CONFIG: JSON.stringify({ schemaVersion: 1,
        activityId: operatorProfile.activityId, sessionId: operatorProfile.sessionId,
        policyDigest: operatorProfile.policyDigest,
        root: '/home/user/Operators',
        filePrefix: operatorProfile.outputPrefix,
        manifestPrefix: `.codeflare/operators/${operatorProfile.activityId}/`,
        deadline: operatorProfile.deadline }),
    }),
    // Terminal server port
    TERMINAL_PORT: String(TERMINAL_SERVER_PORT),
    // Auth token for container HTTP requests
    CONTAINER_AUTH_TOKEN: state._containerAuthToken ?? '',
    SESSION_ID: state._sessionId || '',
    // Tab configuration (JSON string for the terminal server to parse)
    ...(state._tabConfig && { TAB_CONFIG: JSON.stringify(state._tabConfig) }),
    // LLM API keys for the consult-llm-mcp MCP server. Injected under a
    // CODEFLARE_ namespace (NOT the bare OPENAI_API_KEY / GEMINI_API_KEY) so the
    // coding agents (Pi, opencode, antigravity) cannot auto-detect them as their
    // own provider credentials and silently bill the user's API account - the
    // exact failure that drained the user's OpenAI quota. entrypoint.sh maps them
    // back to the standard names ONLY inside the consult-llm MCP server's scoped
    // env block. Suppressed in enterprise mode, where models route through the AI
    // Gateway BYOK and per-user LLM keys do not exist.
    ...(!restrictedOperator && !isEnterpriseMode(env) && state._openaiApiKey && { CODEFLARE_OPENAI_API_KEY: state._openaiApiKey }),
    ...(!restrictedOperator && !isEnterpriseMode(env) && state._geminiApiKey && { CODEFLARE_GEMINI_API_KEY: state._geminiApiKey }),
    // Encryption key for rclone SSE-C. Omitted in Governed Mode (R2_SSE_DISABLED, REQ-ENTERPRISE-018):
    // SSE-C is off there, so rclone never uses it (entrypoint.sh skips the sse_customer_key block) and
    // this high-power shared key (also the vault HKDF master + secret-at-rest key) must not sit unused
    // in the container. Consequence (REQ-ENTERPRISE-016/020): under strict egress + Governed Mode the
    // container carries NO real secret except the DO-issued CONTAINER_AUTH_TOKEN — R2/GitHub/Cloudflare
    // creds are all non-secret placeholders. Non-Governed (SSE-C on) still emits it: rclone needs it.
    ...(state._encryptionKey && !state._r2SseDisabled && !restrictedOperator && { ENCRYPTION_KEY: state._encryptionKey }),
    // REQ-ENTERPRISE-018 (Governed Mode): when this bucket's R2 SSE-C is disabled,
    // tell entrypoint.sh to omit the SSE-C block from rclone.conf and re-enable
    // checksums (R2 default at-rest encryption keeps usable MD5 ETags). Emitted only
    // when active so a non-Governed container's env is byte-identical to today.
    ...(state._r2SseDisabled && { R2_SSE_DISABLED: 'true' }),
    // One transport boolean owns both image-authoritative entrypoint skips.
    ...(state._remoteCurationActive && !restrictedOperator && { REMOTE_CURATION_ACTIVE: 'true' }),
    ...(state._remoteCurationActive && !restrictedOperator && state._remoteCurationReleaseDigest && {
      REMOTE_CURATION_RELEASE_DIGEST: state._remoteCurationReleaseDigest,
    }),
    ...(state._remoteCurationActive && !restrictedOperator && state._remoteCurationManifestDigest && {
      REMOTE_CURATION_MANIFEST_DIGEST: state._remoteCurationManifestDigest,
    }),
    ...(state._managedResourcePolicy && state._managedResourcePolicy !== 'mutable' && !restrictedOperator && {
      MANAGED_RESOURCE_POLICY: state._managedResourcePolicy,
      MANAGED_RESOURCE_PATHS_DIGEST: state._managedResourcePathsDigest!,
    }),
    // Deploy credentials (GitHub + Cloudflare for push & deploy).
    // REQ-GITHUB-003: in enterprise mode the real GitHub token must NEVER enter the
    // container — emit a non-secret placeholder so git/`gh` (and Copilot's GitHub
    // features) run in authed mode while the egress GitHubInterceptor swaps in the
    // real per-user token at the github.com / api.github.com boundary (see
    // container/container-interception.ts github entry + github-interceptor.ts). Emitted
    // only when the user is connected (a token exists to inject), so an unconnected
    // enterprise session gets no GH_TOKEN and git/`gh` stay unauthenticated.
    // Non-enterprise is unchanged: the real token (deploy-keys entry, now also
    // OAuth-populated) flows as GH_TOKEN verbatim — byte-identical to today.
    ...(state._githubToken &&
      (isEnterpriseMode(env) || restrictedOperator
        ? { GH_TOKEN: ENTERPRISE_GH_TOKEN_PLACEHOLDER }
        : { GH_TOKEN: state._githubToken })),
    // CLOUDFLARE_API_TOKEN: non-enterprise keeps its existing PAT/OAuth-placeholder
    // behavior. Enterprise owner OAuth stays Worker-side; the only
    // CLOUDFLARE_API_TOKEN it may emit is the non-secret browser-run PLACEHOLDER
    // (REQ-BROWSER-008) — applyEnterpriseBrowserToken sets `_cloudflareApiToken` to the
    // placeholder when an admin Browser Rendering token is configured (else null). The real
    // token never enters the container; the CloudflareBrowserInterceptor injects it
    // worker-side. Defense-in-depth: in enterprise emit ONLY when the value is exactly the
    // placeholder, so a real token reaching `_cloudflareApiToken` via any path can never leak.
    ...(!restrictedOperator && state._cloudflareApiToken &&
      (!isEnterpriseMode(env) || state._cloudflareApiToken === ENTERPRISE_BROWSER_TOKEN_PLACEHOLDER) &&
      { CLOUDFLARE_API_TOKEN: state._cloudflareApiToken }),
    // CLOUDFLARE_ACCOUNT_ID is non-secret. Non-enterprise = the deploy account; enterprise =
    // the wizard-configured Browser Rendering account (browser-run builds its API URL from it,
    // and the interceptor matches that account). Emitted in both modes when present.
    ...(state._cloudflareAccountId && { CLOUDFLARE_ACCOUNT_ID: state._cloudflareAccountId }),
    // REQ-AGENT-240 AC1/5: independent owner metadata, even without Browser Run.
    ...(!restrictedOperator && state._cloudflareOauthAccountId && {
      CLOUDFLARE_OAUTH_ACCOUNT_ID: state._cloudflareOauthAccountId,
    }),
    // REQ-GITHUB-004: session clone directive. entrypoint.sh clones the repo into
    // $USER_WORKSPACE/<repo-name> at start (after the git credential helper is
    // configured, before the agent autostarts), refusing on a name collision.
    // Only emit when set so a session with no clone request gets neither var.
    ...(!restrictedOperator && state._gitCloneRepo && { GIT_CLONE_REPO: state._gitCloneRepo }),
    ...(!restrictedOperator && state._gitCloneRef && { GIT_CLONE_REF: state._gitCloneRef }),
    // Restricted operator sessions must not restore ordinary user workspaces.
    ...(!restrictedOperator && state._gitCloneTargets && { GIT_CLONE_TARGETS: state._gitCloneTargets }),
    // Session mode (controls memory persistence in entrypoint.sh)
    SESSION_MODE: state._sessionMode,
    ...(!restrictedOperator && (state._mcpPortals?.length ?? 0) > 0
      ? { CODEFLARE_MCP_PORTALS_JSON: JSON.stringify(state._mcpPortals) } : {}),
    CODEFLARE_SESSION_WORKSPACE: state._sessionWorkspace,
    CODEFLARE_TERMINAL_MODE: state._terminalMode,
    // REQ-MEM-001 AC4: user's IANA timezone. The capture haiku resolves
    // wall-clock time as TZ="$USER_TIMEZONE" date '+%Y-%m-%dT...'; only
    // emit when set so the entrypoint's existing fallback chain ($TZ ->
    // /etc/timezone -> UTC) handles the unset case.
    ...(state._userTimezone && { USER_TIMEZONE: state._userTimezone }),
    // Enterprise-mode flag (REQ-ENTERPRISE-005). The ONLY enterprise env the
    // container needs: it gates the entrypoint.sh block that installs the
    // Cloudflare containers CA and points each agent at the constant provider
    // base-URLs. Read straight from the Worker deploy var (no per-session
    // injection) - the actual LLM routing is done by the DO's outbound
    // interception (see container/container-interception.ts), which
    // keeps every credential, gateway URL, and token OUT of the container.
    // Emitted only when ENTERPRISE_MODE=active, so a non-enterprise container's
    // env is byte-identical to today.
    ...(isEnterpriseMode(env) && { ENTERPRISE_MODE: 'active' }),
    // REQ-ENTERPRISE-005 (revised): the dynamic-route NAMES + the default route's
    // reasoning grade ARE fanned into the container (amends the prior "route name
    // NOT fanned" invariant). entrypoint.sh builds Pi models.json from the catalog,
    // sets Copilot COPILOT_MODEL + Pi defaultModel to the default route, and Pi
    // defaultThinkingLevel from the reasoning grade. NO credential / gateway URL /
    // token is fanned — those still never enter the container; the LlmInterceptor
    // maps the slash-free handle to dynamic/<route> on egress. Emitted only when
    // enterprise AND present, so a non-enterprise (or unconfigured) container's env
    // is byte-identical to today.
    ...(isEnterpriseMode(env) && !restrictedOperator && state._allowPersonalPiProviders === true && { ENTERPRISE_PI_PERSONAL_PROVIDERS: 'true' }),
    // REQ-ENTERPRISE-088/089: source is a human startup preference, never permission.
    ...(isEnterpriseMode(env) && !restrictedOperator && state._piDefaultSource === 'pi-native' && { ENTERPRISE_PI_DEFAULT_SOURCE: 'pi-native' }),
    ...(isEnterpriseMode(env) && { ENTERPRISE_ROUTE_CATALOG: JSON.stringify(state._routeCatalog) }),
    ...(isEnterpriseMode(env) && state._defaultRoute && { ENTERPRISE_DEFAULT_ROUTE: state._defaultRoute }),
    ...(isEnterpriseMode(env) && state._defaultReasoning !== null && { ENTERPRISE_DEFAULT_REASONING: state._defaultReasoning }),
    // REQ-ENTERPRISE-012: per-route context-window map (route name -> tokens), a
    // non-secret routing hint. entrypoint.sh sets each Pi model's contextWindow from
    // it (falling back to DEFAULT_ROUTE_CONTEXT_WINDOW per route). Emitted only when
    // enterprise AND configured, so a non-enterprise/unconfigured env is byte-identical.
    ...(isEnterpriseMode(env) && { ENTERPRISE_ROUTE_CONTEXT_WINDOWS: JSON.stringify(state._routeContextWindows) }),
    ...(isEnterpriseMode(env) && { ENTERPRISE_ROUTE_REASONING_LEVELS: JSON.stringify(state._routeReasoningLevels ?? {}) }),
    ...(isEnterpriseMode(env) && { ENTERPRISE_MODEL_DISPLAY_NAMES: JSON.stringify(state._modelDisplayNames ?? {}) }),
    ...(isEnterpriseMode(env) && { ENTERPRISE_PROMPT_CACHE_TARGETS: JSON.stringify(state._promptCacheTargets ?? []) }),
  };
}

// ---------------------------------------------------------------------------
// setBucketName logic
// ---------------------------------------------------------------------------

/**
 * Persist the bucket name and apply credentials to the mutable state.
 * Returns updated copies of changed state fields (caller must assign them).
 */
export async function applyBucketName(
  state: ContainerEnvState,
  name: string,
  env: Env,
  storage: { put: (key: string, value: unknown) => Promise<void> },
  r2Creds?: SetBucketNameCreds,
): Promise<void> {
  const sessionId = r2Creds?.sessionId;
  if (sessionId !== undefined && !SESSION_ID_PATTERN.test(sessionId)) {
    throw new Error('Invalid session identity');
  }
  if (sessionId) {
    await storage.put('_sessionId', sessionId);
    state._sessionId = sessionId;
  }
  if (r2Creds?.userEmail !== undefined) {
    state._userEmail = r2Creds.userEmail;
    await storage.put('userEmail', r2Creds.userEmail);
  }
  if (r2Creds?.userGroups !== undefined) {
    state._userGroups = [...r2Creds.userGroups];
    await storage.put('userGroups', state._userGroups);
  }
  if (r2Creds?.routeCatalog !== undefined) {
    state._allowPersonalPiProviders = r2Creds.allowPersonalPiProviders === true;
    await storage.put('allowPersonalPiProviders', state._allowPersonalPiProviders);
    state._piDefaultSource = r2Creds.piDefaultSource ?? 'managed';
    await storage.put('piDefaultSource', state._piDefaultSource);
    state._routeCatalog = [...r2Creds.routeCatalog];
    state._defaultRoute = r2Creds.defaultRoute ?? null;
    state._defaultReasoning = r2Creds.defaultReasoning ?? null;
    state._routeContextWindows = structuredClone(r2Creds.routeContextWindows ?? {});
    state._routeReasoningLevels = structuredClone(r2Creds.routeReasoningLevels ?? {});
    state._modelDisplayNames = structuredClone(r2Creds.modelDisplayNames ?? {});
    state._promptCacheTargets = [...(r2Creds.promptCacheTargets ?? [])];
    await Promise.all([
      storage.put('routeCatalog', state._routeCatalog),
      storage.put('defaultRoute', state._defaultRoute),
      storage.put('defaultReasoning', state._defaultReasoning),
      storage.put('routeContextWindows', state._routeContextWindows),
      storage.put('routeReasoningLevels', state._routeReasoningLevels),
      storage.put('modelDisplayNames', state._modelDisplayNames),
      storage.put('promptCacheTargets', state._promptCacheTargets),
    ]);
  }
  state._bucketName = name;
  await storage.put('bucketName', name);
  if (r2Creds?.syncPolicyMode !== undefined) {
    state._syncPolicyMode = r2Creds.syncPolicyMode;
    await storage.put('syncPolicyMode', r2Creds.syncPolicyMode);
  }
  if (typeof r2Creds?.workspaceSyncEnabled === 'boolean') {
    state._workspaceSyncEnabled = r2Creds.workspaceSyncEnabled;
    await storage.put('workspaceSyncEnabled', r2Creds.workspaceSyncEnabled);
  }
  if (typeof r2Creds?.fastStartEnabled === 'boolean') {
    state._fastStartEnabled = r2Creds.fastStartEnabled;
    await storage.put('fastStartEnabled', r2Creds.fastStartEnabled);
  }

  // Store tab config if provided
  if (r2Creds?.tabConfig) {
    state._tabConfig = r2Creds.tabConfig;
    await storage.put('tabConfig', r2Creds.tabConfig);
  }

  // Store LLM API keys in instance memory only (not persisted to DO storage; injected per container start)
  if (r2Creds?.openaiApiKey !== undefined) state._openaiApiKey = r2Creds.openaiApiKey || null;
  if (r2Creds?.geminiApiKey !== undefined) state._geminiApiKey = r2Creds.geminiApiKey || null;

  // Store deploy credentials in instance memory only (not persisted to DO storage; injected per container start)
  if (r2Creds?.githubToken) state._githubToken = r2Creds.githubToken;
  if (r2Creds?.cloudflareApiToken) state._cloudflareApiToken = r2Creds.cloudflareApiToken;
  if (r2Creds?.cloudflareAccountId) state._cloudflareAccountId = r2Creds.cloudflareAccountId;
  // REQ-AGENT-240 AC4: partial omission preserves; explicit null clears. Never persist.
  if (r2Creds?.cloudflareOauthAccountId !== undefined) {
    state._cloudflareOauthAccountId = r2Creds.cloudflareOauthAccountId;
  }

  // Store encryption key in instance memory
  if (r2Creds?.encryptionKey) state._encryptionKey = r2Creds.encryptionKey;

  // REQ-ENTERPRISE-018: Governed Mode regime (re-sent each start). Default false
  // (SSE-C on) when omitted, so a non-Governed container is byte-identical to today.
  state._r2SseDisabled = r2Creds?.r2SseDisabled === true;
  state._remoteCurationActive = r2Creds?.remoteCurationActive === true;
  const remoteCurationReleaseDigest = r2Creds?.remoteCurationReleaseDigest;
  state._remoteCurationReleaseDigest = state._remoteCurationActive
    && typeof remoteCurationReleaseDigest === 'string'
    && /^[0-9a-f]{64}$/.test(remoteCurationReleaseDigest)
    ? remoteCurationReleaseDigest
    : null;
  const remoteCurationManifestDigest = r2Creds?.remoteCurationManifestDigest;
  state._remoteCurationManifestDigest = state._remoteCurationActive
    && typeof remoteCurationManifestDigest === 'string'
    && /^[0-9a-f]{64}$/.test(remoteCurationManifestDigest)
    ? remoteCurationManifestDigest
    : null;
  setManagedResourceIdentity(
    state,
    r2Creds?.managedResourcePolicy ?? 'mutable',
    r2Creds?.managedResourcePathsDigest,
  );

  // Store session mode in instance memory only (not persisted to DO storage; re-sent on each container start)
  if (r2Creds?.sessionMode) state._sessionMode = r2Creds.sessionMode;

  if (r2Creds?.sessionWorkspace) {
    await storage.put('sessionWorkspace', r2Creds.sessionWorkspace);
    state._sessionWorkspace = r2Creds.sessionWorkspace;
  }
  if (r2Creds?.terminalMode) {
    await storage.put('terminalMode', r2Creds.terminalMode);
    state._terminalMode = r2Creds.terminalMode;
  }

  // REQ-MEM-001 AC4: persist userTimezone so the capture pipeline sees
  // the user's IANA zone on subsequent DO wakes too (the env var flows
  // through buildEnvVars to the container's entrypoint). Persist BEFORE
  // mutating state so a storage failure does not split-brain (in-memory
  // env reflects new tz while next wake hydrates the stale value).
  // Garbage / path-traversal shapes are dropped at this boundary.
  const tz = normalizeIanaTz(r2Creds?.userTimezone);
  if (tz) {
    await storage.put('userTimezone', tz);
    state._userTimezone = tz;
  }

  // REQ-GITHUB-004: clone target is attached to sessions created from a repository.
  // Kept in instance memory only (not persisted to DO storage); the Worker re-sends
  // it from session KV on every start. entrypoint refuses an existing target, so a
  // warm restart preserves the workspace and a fresh ephemeral workspace re-clones.
  if (r2Creds?.gitCloneRepo) state._gitCloneRepo = r2Creds.gitCloneRepo;
  if (r2Creds?.gitCloneRef) state._gitCloneRef = r2Creds.gitCloneRef;
  if (r2Creds?.gitCloneTargets !== undefined) {
    state._gitCloneTargets = r2Creds.gitCloneTargets || null;
  }

  // Use Worker-provided R2 credentials (most reliable — Worker definitely has secrets)
  if (r2Creds?.r2AccessKeyId) state._r2AccessKeyId = r2Creds.r2AccessKeyId;
  if (r2Creds?.r2SecretAccessKey) state._r2SecretAccessKey = r2Creds.r2SecretAccessKey;
  if (r2Creds?.r2AccountId) state._r2AccountId = r2Creds.r2AccountId;
  if (r2Creds?.r2Endpoint) state._r2Endpoint = r2Creds.r2Endpoint;

  // Fall back to getR2Config only if Worker didn't provide account ID
  if (!state._r2AccountId) {
    try {
      const r2Config = await getR2Config(env);
      state._r2AccountId = r2Config.accountId;
      state._r2Endpoint = r2Config.endpoint;
    } catch (err) {
      logger.warn('R2 config not available in setBucketName', {
        error: toErrorMessage(err),
      });
    }
  }

  logger.info('Stored bucket name', { bucketName: name });
}

// ---------------------------------------------------------------------------
// Preference update on restart (idempotent path)
// ---------------------------------------------------------------------------

/**
 * Update user preferences on a restart when the bucket name is already set.
 * Mutates `state` in place. Returns true if any preference changed (caller
 * should regenerate envVars).
 */
export async function applyPrefsOnRestart(
  state: ContainerEnvState,
  storage: { put: (key: string, value: unknown) => Promise<void> },
  input: RestartPrefsInput,
): Promise<boolean> {
  let changed = false;

  if (input.sessionId) {
    await storage.put('_sessionId', input.sessionId);
    state._sessionId = input.sessionId;
    changed = true;
  }

  if (input.syncPolicyMode !== undefined && input.syncPolicyMode !== state._syncPolicyMode) {
    state._syncPolicyMode = input.syncPolicyMode;
    await storage.put('syncPolicyMode', input.syncPolicyMode);
    changed = true;
  }

  if (typeof input.workspaceSyncEnabled === 'boolean' && input.workspaceSyncEnabled !== state._workspaceSyncEnabled) {
    state._workspaceSyncEnabled = input.workspaceSyncEnabled;
    await storage.put('workspaceSyncEnabled', input.workspaceSyncEnabled);
    changed = true;
    logger.info('Updated workspaceSyncEnabled on restart', { workspaceSyncEnabled: input.workspaceSyncEnabled });
  }

  if (typeof input.fastStartEnabled === 'boolean' && input.fastStartEnabled !== state._fastStartEnabled) {
    state._fastStartEnabled = input.fastStartEnabled;
    await storage.put('fastStartEnabled', input.fastStartEnabled);
    changed = true;
    logger.info('Updated fastStartEnabled on restart', { fastStartEnabled: input.fastStartEnabled });
  }

  if (input.tabConfig) {
    state._tabConfig = input.tabConfig;
    await storage.put('tabConfig', input.tabConfig);
    changed = true;
  }

  // REQ-MEM-001 AC4: userTimezone may change between sessions if the
  // user travels or fixes a wrong value via the Dashboard auto-sync.
  // Update state + storage when the new value differs from the cached
  // one so the next container start emits the correct USER_TIMEZONE.
  //
  // Sticky-once-set semantics: undefined / empty / malformed shapes are
  // no-op (cannot clear an existing value). The Worker filters empty
  // strings upstream via the truthy spread in buildSetBucketNameBody, so
  // in practice the field is either omitted entirely or carries a real
  // IANA identifier. Persist BEFORE state mutation to avoid split-brain
  // on storage failure (in-memory env would emit the new tz while the
  // next wake would hydrate the stale stored value).
  const tzRestart = normalizeIanaTz(input.userTimezone);
  if (tzRestart && tzRestart !== state._userTimezone) {
    await storage.put('userTimezone', tzRestart);
    state._userTimezone = tzRestart;
    changed = true;
    logger.info('Updated userTimezone on restart', { userTimezone: tzRestart });
  }

  // Fresh startup snapshots send explicit null for removed LLM/deploy keys.
  // Omission still means not loaded in a partial update; never clear other keys.
  if (input.openaiApiKey !== undefined) {
    state._openaiApiKey = input.openaiApiKey || null;
    changed = true;
  }
  if (input.geminiApiKey !== undefined) {
    state._geminiApiKey = input.geminiApiKey || null;
    changed = true;
  }
  if (input.githubToken !== undefined) {
    state._githubToken = input.githubToken || null;
    changed = true;
  }
  if (input.cloudflareApiToken !== undefined) {
    state._cloudflareApiToken = input.cloudflareApiToken || null;
    changed = true;
  }
  if (input.cloudflareAccountId !== undefined) {
    state._cloudflareAccountId = input.cloudflareAccountId || null;
    changed = true;
  }
  if (input.cloudflareOauthAccountId !== undefined) {
    state._cloudflareOauthAccountId = input.cloudflareOauthAccountId;
    changed = true;
  }
  if (input.encryptionKey !== undefined) {
    state._encryptionKey = input.encryptionKey || null;
    changed = true;
  }
  // REQ-ENTERPRISE-018: re-apply the Governed Mode regime on restart so an admin's
  // policy flip (migration → marker change) re-emits R2_SSE_DISABLED for the next
  // container start. Always present on the wire as a boolean; only regenerate env
  // when it actually changes.
  if (typeof input.r2SseDisabled === 'boolean' && input.r2SseDisabled !== (state._r2SseDisabled === true)) {
    state._r2SseDisabled = input.r2SseDisabled;
    changed = true;
  }
  if (typeof input.remoteCurationActive === 'boolean' && input.remoteCurationActive !== (state._remoteCurationActive === true)) {
    state._remoteCurationActive = input.remoteCurationActive;
    changed = true;
  }
  if (input.remoteCurationReleaseDigest !== undefined) {
    const digest = input.remoteCurationActive === true && /^[0-9a-f]{64}$/.test(input.remoteCurationReleaseDigest ?? '')
      ? input.remoteCurationReleaseDigest
      : null;
    if (digest !== (state._remoteCurationReleaseDigest ?? null)) {
      state._remoteCurationReleaseDigest = digest;
      changed = true;
    }
  }
  if (input.remoteCurationManifestDigest !== undefined) {
    const digest = input.remoteCurationActive === true && /^[0-9a-f]{64}$/.test(input.remoteCurationManifestDigest ?? '')
      ? input.remoteCurationManifestDigest
      : null;
    if (digest !== (state._remoteCurationManifestDigest ?? null)) {
      state._remoteCurationManifestDigest = digest;
      changed = true;
    }
  }
  if (input.managedResourcePolicy !== undefined) {
    changed = setManagedResourceIdentity(
      state,
      input.managedResourcePolicy,
      input.managedResourcePathsDigest,
    ) || changed;
  }
  if (input.sessionMode) {
    state._sessionMode = input.sessionMode;
    changed = true;
  }
  if (input.sessionWorkspace && input.sessionWorkspace !== state._sessionWorkspace) {
    await storage.put('sessionWorkspace', input.sessionWorkspace);
    state._sessionWorkspace = input.sessionWorkspace;
    changed = true;
  }
  if (input.terminalMode && input.terminalMode !== state._terminalMode) {
    await storage.put('terminalMode', input.terminalMode);
    state._terminalMode = input.terminalMode;
    changed = true;
  }

  // REQ-GITHUB-014 AC1: the Durable Object may outlive its ephemeral container,
  // but may also wake with only persisted configuration. Reapply the immutable
  // session clone target in memory so every container start receives it. A missing
  // ref explicitly clears a stale in-memory ref for the same repository.
  if (input.gitCloneRepo && (
    input.gitCloneRepo !== state._gitCloneRepo
    || (input.gitCloneRef ?? null) !== state._gitCloneRef
  )) {
    state._gitCloneRepo = input.gitCloneRepo;
    state._gitCloneRef = input.gitCloneRef ?? null;
    changed = true;
  }
  // REQ-GITHUB-015 AC4: the tracked-repository list grows and shrinks over a
  // session's life, so the latest Worker-provided list always wins.
  if (input.gitCloneTargets !== undefined) {
    const nextGitCloneTargets = input.gitCloneTargets || null;
    if (nextGitCloneTargets !== state._gitCloneTargets) {
      state._gitCloneTargets = nextGitCloneTargets;
      changed = true;
    }
  }

  // Update userEmail on restart (critical for Timekeeper pings)
  if (input.userEmail && input.userEmail !== state._userEmail) {
    state._userEmail = input.userEmail;
    await storage.put('userEmail', input.userEmail);
    logger.info('Updated userEmail on restart', { userEmail: input.userEmail });
  }

  // Update userGroups on restart so a changed Access-group membership re-stamps the
  // per-group cf-aig-metadata tags on the next interception (REQ-ENTERPRISE-004
  // revised). Value equality (JSON.stringify) — a reference !== compare on arrays
  // is always true and would churn storage every restart.
  if (input.userGroups && JSON.stringify(input.userGroups) !== JSON.stringify(state._userGroups)) {
    state._userGroups = input.userGroups;
    await storage.put('userGroups', input.userGroups);
    logger.info('Updated userGroups on restart', { userGroups: input.userGroups });
  }

  // Update the dynamic-route config on restart so a changed Setup catalog / default
  // route:reasoning re-emits the entrypoint env on the next start (REQ-ENTERPRISE-005
  // revised). These DO affect buildEnvVars output (unlike userGroups, which only
  // shapes interceptor props), so they set `changed` to regenerate the env. Value
  // equality (JSON.stringify) on the catalog array — a reference !== compare is
  // always true and would churn storage every restart.
  if (input.allowPersonalPiProviders !== undefined && input.allowPersonalPiProviders !== state._allowPersonalPiProviders) {
    state._allowPersonalPiProviders = input.allowPersonalPiProviders;
    await storage.put('allowPersonalPiProviders', input.allowPersonalPiProviders);
    changed = true;
  }
  if (input.piDefaultSource !== undefined && input.piDefaultSource !== state._piDefaultSource) {
    state._piDefaultSource = input.piDefaultSource;
    await storage.put('piDefaultSource', input.piDefaultSource);
    changed = true;
  }
  if (input.routeCatalog !== undefined && JSON.stringify(input.routeCatalog) !== JSON.stringify(state._routeCatalog)) {
    state._routeCatalog = input.routeCatalog;
    await storage.put('routeCatalog', input.routeCatalog);
    changed = true;
    logger.info('Updated routeCatalog on restart', { routeCatalog: input.routeCatalog });
  }
  // `!== undefined`, not truthiness: an empty-string default route/reasoning is the
  // meaningful "admin cleared / default drifted out of catalog" reset — the resolver
  // emits '' for reasoning-off and for a dropped default. A truthiness guard would
  // swallow that reset and strand the container on a stale elevated grade (the
  // documented empty-reset trap). buildEnvVars omits the env var when state holds '',
  // so an empty value surfaces downstream as "reasoning off".
  if (input.defaultRoute !== undefined && input.defaultRoute !== state._defaultRoute) {
    state._defaultRoute = input.defaultRoute;
    await storage.put('defaultRoute', input.defaultRoute);
    changed = true;
    logger.info('Updated defaultRoute on restart', { defaultRoute: input.defaultRoute });
  }
  if (input.defaultReasoning !== undefined && input.defaultReasoning !== state._defaultReasoning) {
    state._defaultReasoning = input.defaultReasoning;
    await storage.put('defaultReasoning', input.defaultReasoning);
    changed = true;
    logger.info('Updated defaultReasoning on restart', { defaultReasoning: input.defaultReasoning });
  }
  // REQ-ENTERPRISE-012: value-equality compare on the map (a reference !== compare
  // would churn storage every restart), mirroring routeCatalog above.
  if (input.routeContextWindows !== undefined && JSON.stringify(input.routeContextWindows) !== JSON.stringify(state._routeContextWindows)) {
    state._routeContextWindows = input.routeContextWindows;
    await storage.put('routeContextWindows', input.routeContextWindows);
    changed = true;
    logger.info('Updated routeContextWindows on restart', { routeContextWindows: input.routeContextWindows });
  }
  if (input.routeReasoningLevels !== undefined && JSON.stringify(input.routeReasoningLevels) !== JSON.stringify(state._routeReasoningLevels)) {
    state._routeReasoningLevels = input.routeReasoningLevels;
    await storage.put('routeReasoningLevels', input.routeReasoningLevels);
    changed = true;
    logger.info('Updated routeReasoningLevels on restart', { routes: Object.keys(input.routeReasoningLevels) });
  }
  if (input.modelDisplayNames !== undefined && JSON.stringify(input.modelDisplayNames) !== JSON.stringify(state._modelDisplayNames)) {
    state._modelDisplayNames = input.modelDisplayNames;
    await storage.put('modelDisplayNames', input.modelDisplayNames);
    changed = true;
    logger.info('Updated modelDisplayNames on restart', { models: Object.keys(input.modelDisplayNames) });
  }
  if (input.promptCacheTargets !== undefined && JSON.stringify(input.promptCacheTargets) !== JSON.stringify(state._promptCacheTargets)) {
    // Empty is authoritative: revoke old Pi capabilities when a target stops
    // being eligible. Return changed so the next start regenerates models.json.
    state._promptCacheTargets = input.promptCacheTargets;
    await storage.put('promptCacheTargets', input.promptCacheTargets);
    changed = true;
  }

  return changed;
}
