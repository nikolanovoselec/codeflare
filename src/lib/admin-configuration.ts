import { normalizeCloudflareAccountIds, readCloudflareOAuthAccountIds, saveCloudflareOAuthAccountIds } from './cloudflare-oauth-account-policy';
import { z } from 'zod';
import { readSyncPolicyMode, syncPolicyModeSchema } from './sync-policy';
import type { Env } from '../types';
import { AgentTypeSchema } from '../types';
import { getAllUsers } from './access-policy';
import { parseAccessGroups, resolveBucketName } from './access';
import { CONFIGURABLE_ENTERPRISE_AGENTS, installedAgents } from './agent-allowlist';
import { ADMIN_CONFIGURATION_KEYS, SETUP_KEYS, getPreferencesKey, getUsageReportNextKey } from './kv-keys';
import { encryptAndStore, getOrImportKey, readCredentialValue } from './kv-crypto';
import { isOnboardingLandingPageActive, isSaasModeActive, isSessionOidcMode } from './onboarding';
import { isEnterpriseMode } from './subscription';
import { parseGithubSignInUrl, readGithubSignInUrl } from './github-token';
import { nextReportDelivery, normalizeReportSettings, type EnabledReportSettings, type ReportSettingsInput, type StoredReportSettings } from './usage-reports';
import { isUsageRate, type UsageRate } from './usage-rate';
import { handleCreateAccessApp } from '../routes/setup/access';
import { handleConfigureCustomDomain } from '../routes/setup/custom-domain';
import { getWorkerNameFromHostname } from '../routes/setup/shared';
import { reactivateUsageUser } from './admin-usage';
import { REASONING_PROFILE_IDS, canonicalJson, getBuiltInProfile, getBuiltInProfileRef, parseRouteSettings, serializeRouteSettings } from './reasoning-profiles';
import { dynamicRouteSchema, gatewayCoordinates, gatewayDraftSchema, listCustomProviderSlugs, listCustomProviderSlugsForProviders, listNativeProviderConfigs, parseGatewayUrl, resolveGatewayConnection, selectNativeProviderConfig } from './ai-gateway-management';
import { nativeProfileRefKey, nativeTargetDraftSchema, nativeTargetHandle, nativeTargetIdFromHandle, nativeVerificationMatches, parseNativeAiTargets, readNativeTargetCheck, rebindNativeVerificationConnection, reconcileNativeTargets, sanitizeNativeTarget, serializeNativeAiTargets, type NativeProviderAuthority } from './native-ai-targets';
import { preservesDisabledNativeTarget } from './native-ai-target-draft';
import { jwtStampingPolicySchema, parseJwtStampingPolicy } from '../operators/jwt-stamping';
import {
  assignmentBackendDescriptions, fallbackRoutingSchema, loadCheckedRouteInventory, readRouteCheck,
  rebindVerificationConnection, routeCheckIdSchema, verificationMatches, type FallbackRouting,
} from './reasoning-verification';
import {
  getProfileForRef,
  getRouteReasoningProfile,
  migrateLegacyReasoningAssignments,
  parseReasoningConfiguration,
  reasoningConfigurationWarnings,
  serializeReasoningConfiguration,
  validateReasoningConfigurationUpdate,
  type ReasoningConfiguration,
} from './reasoning-configuration';
import {
  configureManagedEnvironment,
  readManagedEnvironmentSnapshot,
  resolveManagedResourcePolicy,
} from './remote-curation';

export const CONFIGURATION_SECTIONS = [
  'access',
  'domain',
  'aiRouting',
  'codingAgents',
  'browserRendering',
  'securityEgress',
  'dataGovernance',
  'managedEnvironment',
  'github',
  'cloudflareConnection',
  'usageReports',
] as const;

export type ConfigurationSection = typeof CONFIGURATION_SECTIONS[number];
export type AdministrationMode = 'default' | 'onboarding' | 'saas' | 'enterprise';
export type ConfigurationValues = Record<string, unknown>;

interface ConfigurationTask {
  id: string;
  dependsOn: string[];
}

interface ConfigurationChange {
  field: string;
  before?: unknown;
  after?: unknown;
  secret?: { willReplace: boolean };
}

export interface ConfigurationPreview {
  section: ConfigurationSection;
  baseRevision: number;
  currentRevision: number;
  changes: ConfigurationChange[];
  tasks: ConfigurationTask[];
  warnings: Array<{ code: string; message: string }>;
  exclusions: string[];
}

const COMMON_SECTIONS: ConfigurationSection[] = [
  'access', 'domain', 'dataGovernance', 'managedEnvironment', 'github', 'cloudflareConnection', 'usageReports',
];

const ENTERPRISE_SECTIONS: ConfigurationSection[] = [
  'access', 'domain', 'aiRouting', 'codingAgents', 'browserRendering', 'securityEgress',
  'dataGovernance', 'managedEnvironment', 'github', 'cloudflareConnection', 'usageReports',
];

const email = z.string().trim().toLowerCase().email();
const name = z.string().trim().min(1).max(256).refine((value) => !/[,\r\n]/.test(value));
const reasoning = z.enum(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
const domain = z.string().trim().toLowerCase().regex(/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i);
const replacementSecret = z.string().max(2_048).optional().default('');

// Absence preserves older clients' settings. Null explicitly restores tier defaults.
function customScopesSchema(provider: 'github' | 'cloudflare') {
  return z.string().max(4096).transform((text, ctx) => {
    const scopes = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    const cloudflare = provider === 'cloudflare';
    const pattern = cloudflare
      ? /^(?:offline_access|openid|[a-z0-9_-]+\.[a-z0-9_-]+)$/
      : /^[a-z][a-z0-9_-]*(?::[a-z][a-z0-9_-]*)?$/;
    const normalized = cloudflare ? scopes.map(scope => scope.replace(':', '.')) : scopes;
    if (!normalized.length || normalized.some(scope => scope.length > 128 || !pattern.test(scope))
      || new Set(normalized).size !== normalized.length) {
      ctx.addIssue({ code: 'custom', message: 'Enter one valid, unique OAuth scope per line.' });
      return z.NEVER;
    }
    return normalized.join('\n');
  }).nullable().optional();
}

const accessSchema = z.object({
  adminUsers: z.array(email).min(1),
  allowedUsers: z.array(email).optional(),
  userAccessGroups: z.array(name).optional(),
  adminAccessGroups: z.array(name).optional(),
}).strict();

const policyTargetSchema = z.union([dynamicRouteSchema, z.string().refine((value) => nativeTargetIdFromHandle(value) !== null)]);
const aiRoutingSchema = z.object({
  gatewayUrl: gatewayDraftSchema.shape.gatewayUrl,
  gatewayId: z.union([dynamicRouteSchema, z.literal('')]).default(''),
  replacementToken: gatewayDraftSchema.shape.replacementToken.default(''),
  dynamicRoutes: z.array(dynamicRouteSchema).max(256),
  defaultRoute: z.object({ route: z.union([policyTargetSchema, z.literal('')]), reasoning }).strict(),
  routeContextWindows: z.record(z.string(), z.unknown()),
  routeReasoningProfiles: z.record(name, z.string().max(64)).optional(),
  reasoningConfiguration: z.unknown().optional(),
  routeChecks: z.record(dynamicRouteSchema, routeCheckIdSchema.nullable()).optional(),
  nativeTargets: z.array(nativeTargetDraftSchema).max(64).optional(),
  nativeChecks: z.record(z.string().uuid(), z.string().uuid().nullable()).optional(),
  fallbackRouting: fallbackRoutingSchema.optional().default({ enabled: false }),
  groupRouting: z.array(z.object({
    accessGroup: name,
    allowPersonalPiProviders: z.boolean().optional(),
    piDefaultSource: z.enum(['managed', 'pi-native']).optional(),
    routes: z.array(policyTargetSchema),
    defaultRoute: z.union([policyTargetSchema, z.literal('')]),
    reasoning,
  }).strict()),
}).strict().superRefine((value, context) => {
  if (parseGatewayUrl(value.gatewayUrl)?.kind === 'account-api' && !value.gatewayId) {
    context.addIssue({ code: 'custom', message: 'AI Gateway name is required for an account API URL', path: ['gatewayId'] });
  }
  const nativeHandles = new Set(value.nativeTargets?.flatMap((target) => target.id ? [nativeTargetHandle(target.id)] : []) ?? []);
  if (value.dynamicRoutes.some((route) => nativeHandles.has(route))) {
    context.addIssue({ code: 'custom', message: 'A Dynamic Route cannot use a native target handle', path: ['dynamicRoutes'] });
  }
  const policyModels = [...new Set([...value.groupRouting.flatMap((group) => group.routes), ...(value.fallbackRouting.enabled ? value.fallbackRouting.routes : [])])];
  const activeRoutes = policyModels.filter((route) => !nativeHandles.has(route));
  if (!value.defaultRoute.route && value.defaultRoute.reasoning !== 'off') {
    context.addIssue({ code: 'custom', message: 'An empty default route must use Off reasoning', path: ['defaultRoute', 'reasoning'] });
  } else if (value.defaultRoute.route && !policyModels.includes(value.defaultRoute.route)) {
    context.addIssue({ code: 'custom', message: 'Default model must be in the active policy catalog', path: ['defaultRoute', 'route'] });
  }
  if (value.reasoningConfiguration === undefined && activeRoutes.some((route) => !value.routeReasoningProfiles?.[route])) {
    context.addIssue({ code: 'custom', message: 'Every dynamic route requires a reasoning profile', path: ['routeReasoningProfiles'] });
  }
  if (activeRoutes.some((route) => !dynamicRouteSchema.safeParse(route).success || !z.number().int().positive().safeParse(value.routeContextWindows[route]).success)) {
    context.addIssue({ code: 'custom', message: 'Every active dynamic route requires a valid handle and positive context window', path: ['routeContextWindows'] });
  }
  for (const [index, group] of value.groupRouting.entries()) {
    if (group.routes.length === 0) {
      if (group.defaultRoute !== '' || group.reasoning !== 'off') context.addIssue({ code: 'custom', message: 'Empty group policies must use an empty default and Off', path: ['groupRouting', index] });
      continue;
    }
    if (!group.routes.includes(group.defaultRoute) || group.routes.some((route) => !value.dynamicRoutes.includes(route) && !nativeHandles.has(route))) {
      context.addIssue({ code: 'custom', message: 'Group models must use the submitted Dynamic Route or native target catalog', path: ['groupRouting', index] });
    }
  }
});

const syncOnlyGovernanceSchema = z.object({ syncPolicyMode: syncPolicyModeSchema.optional() }).strict();
const reportRate = z.custom<UsageRate>(isUsageRate, 'Invalid usage rate').optional();

const sectionSchemas: Record<ConfigurationSection, z.ZodType<ConfigurationValues>> = {
  access: accessSchema,
  domain: z.object({ customDomain: domain }).strict(),
  aiRouting: aiRoutingSchema,
  codingAgents: z.object({ activeAgents: z.array(AgentTypeSchema).min(1) }).strict(),
  browserRendering: z.object({
    accountId: z.string().trim().max(128).optional().default(''),
    replacementToken: replacementSecret,
  }).strict(),
  securityEgress: z.object({ strictGatewayEgress: z.boolean(), jwtStamping: jwtStampingPolicySchema }).strict(),
  dataGovernance: z.object({ governedMode: z.boolean(), viewOnlyStorage: z.boolean(), syncPolicyMode: syncPolicyModeSchema.optional() }).strict(),
  managedEnvironment: z.discriminatedUnion('enabled', [
    z.object({ enabled: z.literal(false) }).strict(),
    z.object({
      enabled: z.literal(true),
      repository: z.string().trim().max(256),
      personalAccessToken: replacementSecret,
      publicKey: z.string().trim().refine((value) => value === '' || /^[0-9a-f]{64}$/.test(value)),
      immutableResources: z.boolean().optional(),
      disableUserCreatedResources: z.boolean().optional(),
    }).strict(),
  ]),
  github: z.object({
    providerType: z.enum(['app', 'oauth']),
    appClientId: z.string().trim().max(256),
    appReplacementSecret: replacementSecret,
    oauthClientId: z.string().trim().max(256),
    oauthReplacementSecret: replacementSecret,
    customScopes: customScopesSchema('github'),
    signInUrl: z.string().trim().max(2048).optional(),
  }).strict(),
  cloudflareConnection: z.object({
    clientId: z.string().trim().max(256),
    replacementSecret,
    customScopes: customScopesSchema('cloudflare'),
    allowedAccountIds: z.string().max(4096).transform((value, ctx) => {
      try { return normalizeCloudflareAccountIds(value); }
      catch {
        ctx.addIssue({ code: 'custom', message: 'Enter one 32-character Cloudflare account ID per line.' });
        return z.NEVER;
      }
    }).nullable().optional(),
  }).strict(),
  usageReports: z.discriminatedUnion('enabled', [
    z.object({ enabled: z.literal(false), rate: reportRate }).strict(),
    z.object({
      enabled: z.literal(true),
      rate: reportRate,
      recipients: z.array(email).min(1).max(25),
      day: z.number().int().min(1).max(31),
      hour: z.number().int().min(0).max(23),
      timezone: z.string().trim().min(1).max(128),
    }).strict(),
  ]),
};

const TASKS: Record<ConfigurationSection, ConfigurationTask[]> = {
  access: [
    { id: 'store_access_users', dependsOn: [] },
    { id: 'create_access_app', dependsOn: ['store_access_users'] },
  ],
  domain: [
    { id: 'configure_custom_domain', dependsOn: [] },
    { id: 'create_access_app', dependsOn: ['configure_custom_domain'] },
  ],
  aiRouting: [
    { id: 'configure_ai_gateway', dependsOn: [] },
    { id: 'configure_model_routing', dependsOn: ['configure_ai_gateway'] },
  ],
  codingAgents: [{ id: 'configure_active_agents', dependsOn: [] }],
  browserRendering: [{ id: 'configure_browser_rendering', dependsOn: [] }],
  securityEgress: [{ id: 'configure_strict_egress', dependsOn: [] }],
  dataGovernance: [
    { id: 'configure_r2_sse', dependsOn: [] },
    { id: 'configure_downloads_disabled', dependsOn: [] },
    { id: 'configure_sync_policy', dependsOn: [] },
  ],
  managedEnvironment: [{ id: 'configure_managed_environment', dependsOn: [] }],
  github: [{ id: 'configure_github', dependsOn: [] }],
  cloudflareConnection: [{ id: 'configure_cloudflare_connection', dependsOn: [] }],
  usageReports: [{ id: 'configure_usage_reports', dependsOn: [] }],
};

const SETUP_ONLY_TASKS = ['get_account', 'derive_r2_credentials', 'set_secrets', 'configure_turnstile', 'finalize'];
const SECRET_FIELDS: Partial<Record<ConfigurationSection, string[]>> = {
  aiRouting: ['replacementToken'],
  browserRendering: ['replacementToken'],
  managedEnvironment: ['personalAccessToken'],
  github: ['appReplacementSecret', 'oauthReplacementSecret'],
  cloudflareConnection: ['replacementSecret'],
};

export function resolveAdministrationMode(env: Env): AdministrationMode {
  if (isEnterpriseMode(env)) return 'enterprise';
  if (isSaasModeActive(env.SAAS_MODE)) return 'saas';
  if (isOnboardingLandingPageActive(env.ONBOARDING_LANDING_PAGE)) return 'onboarding';
  return 'default';
}

export function applicableConfigurationSections(mode: AdministrationMode): ConfigurationSection[] {
  return [...(mode === 'enterprise' ? ENTERPRISE_SECTIONS : COMMON_SECTIONS)];
}

export function parseConfigurationRevision(raw: string | null): number {
  if (!raw || !/^\d+$/.test(raw)) return 0;
  const revision = Number(raw);
  return Number.isSafeInteger(revision) ? revision : 0;
}

function uniqueSorted(values: string[]): string[] {
  return [...new Set(values.map((value) => value.trim().toLowerCase()))].sort();
}

function normalizeValues(section: ConfigurationSection, mode: AdministrationMode, values: ConfigurationValues): ConfigurationValues {
  if (section === 'access') {
    const admins = uniqueSorted(values.adminUsers as string[]);
    if (mode === 'enterprise') {
      return {
        adminUsers: admins,
        userAccessGroups: uniqueSorted((values.userAccessGroups as string[] | undefined) ?? []),
        adminAccessGroups: uniqueSorted((values.adminAccessGroups as string[] | undefined) ?? []),
      };
    }
    const allowed = uniqueSorted((values.allowedUsers as string[] | undefined) ?? admins);
    return { adminUsers: admins, allowedUsers: allowed };
  }
  if (section === 'aiRouting') {
    const fallback = values.fallbackRouting as FallbackRouting;
    const groups = values.groupRouting as Array<{ accessGroup: string; routes: string[]; defaultRoute: string; reasoning: string }>;
    const nativeHandles = new Set(((values.nativeTargets as Array<{ id?: string }> | undefined) ?? []).flatMap((target) => target.id ? [nativeTargetHandle(target.id)] : []));
    const activeModels = [...new Set([...groups.flatMap((group) => group.routes), ...(fallback.enabled ? fallback.routes : [])])];
    const activeRoutes = activeModels.filter((route) => !nativeHandles.has(route));
    const targetRef = (value: string) => {
      const targetId = nativeHandles.has(value) ? nativeTargetIdFromHandle(value) : null;
      return targetId ? { kind: 'native-target' as const, targetId } : { kind: 'dynamic-route' as const, route: value };
    };
    const normalizedGroups = groups.map((group) => group.routes.some((route) => nativeHandles.has(route))
      ? { ...group, targets: group.routes.map(targetRef), defaultTarget: group.defaultRoute ? targetRef(group.defaultRoute) : undefined }
      : group);
    const normalizedFallback = fallback.enabled ? { ...fallback, targets: fallback.routes.map(targetRef), ...(fallback.defaultRoute && { defaultTarget: targetRef(fallback.defaultRoute) }) } : fallback;
    return {
      ...values,
      dynamicRoutes: activeRoutes,
      fallbackRouting: normalizedFallback,
      groupRouting: normalizedGroups,
      routeContextWindows: parseRouteSettings(values.routeContextWindows).contextWindows,
    };
  }
  if (section === 'usageReports') {
    return normalizeReportSettings(values as unknown as ReportSettingsInput) as unknown as ConfigurationValues;
  }
  return values;
}

function parseJson(raw: string | null, fallback: unknown): unknown {
  if (!raw) return fallback;
  try { return JSON.parse(raw); } catch { return fallback; }
}

function configurationFromProfileIds(
  profiles: Record<string, string>,
  defaultRoute: { route: string; reasoning: string },
  groupRouting: Array<{ accessGroup: string; routes: string[]; defaultRoute: string; reasoning: string }>,
): ReasoningConfiguration {
  const routeSettings = Object.fromEntries(Object.entries(profiles).map(([route, reasoningProfile]) => [route, {
    contextWindow: 1,
    reasoningProfile,
  }]));
  const migration = migrateLegacyReasoningAssignments({
    routeSettings,
    defaults: {
      global: defaultRoute,
      groups: Object.fromEntries(groupRouting.map((group) => [group.accessGroup, group])),
    },
  });
  const assignments = { ...migration.proposed.routeAssignments };
  const errors = migration.errors.filter((error) => {
    const id = profiles[error.route ?? ''];
    const builtIn = id ? getBuiltInProfile(id) : undefined;
    if (builtIn) {
      assignments[error.route!] = { activeProfile: getBuiltInProfileRef(id as (typeof REASONING_PROFILE_IDS)[number]) };
      return false;
    }
    return true;
  });
  if (errors.length > 0) throw new Error(errors.map((error) => error.message).join('; '));
  return parseReasoningConfiguration({ schemaVersion: 1, customProfileRevisions: [], routeAssignments: assignments });
}

async function readReasoningConfiguration(kv: KVNamespace): Promise<ReasoningConfiguration> {
  const raw = await kv.get(SETUP_KEYS.REASONING_CONFIGURATION);
  return parseReasoningConfiguration(raw ?? { schemaVersion: 1, customProfileRevisions: [], routeAssignments: {} });
}

async function normalizeAiReasoningConfiguration(env: Env, values: ConfigurationValues): Promise<ReasoningConfiguration> {
  const dynamicRoutes = values.dynamicRoutes as string[];
  const nativeHandles = new Set(((values.nativeTargets ?? []) as Array<{ id?: string }>).flatMap((target) => target.id ? [nativeTargetHandle(target.id)] : []));
  const defaultRoute = values.defaultRoute as { route: string; reasoning: string };
  const groupRouting = values.groupRouting as Array<{ accessGroup: string; routes: string[]; defaultRoute: string; reasoning: string }>;
  const currentRaw = await env.KV.get(SETUP_KEYS.REASONING_CONFIGURATION);
  const current = currentRaw ? parseReasoningConfiguration(currentRaw) : null;
  let configuration: ReasoningConfiguration;
  if (values.reasoningConfiguration !== undefined) {
    const input = values.reasoningConfiguration as Record<string, unknown>;
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid reasoning configuration');
    const proposedProfiles = input.customProfileRevisions;
    if (!Array.isArray(proposedProfiles)) throw new Error('Invalid custom profile revisions');
    const preservedProfiles = (current?.customProfileRevisions ?? []).filter((prior) => !proposedProfiles.some((candidate) => candidate?.id === prior.id && candidate?.revision === prior.revision));
    const submittedAssignments = input.routeAssignments;
    if (!submittedAssignments || typeof submittedAssignments !== 'object' || Array.isArray(submittedAssignments)) throw new Error('Invalid route assignments');
    const routeAssignments = Object.fromEntries(Object.entries(submittedAssignments).map(([route, value]) => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid route assignment');
      const { verification: _untrusted, ...assignment } = value as Record<string, unknown>;
      return [route, assignment];
    }));
    configuration = parseReasoningConfiguration({ ...input, customProfileRevisions: [...proposedProfiles, ...preservedProfiles], routeAssignments });
  } else if (current) {
    // Legacy ID-only forms can change built-in assignments, but omission of the
    // atomic document must not collect saved revisions or discard unchanged evidence.
    const routeAssignments = { ...current.routeAssignments, ...Object.fromEntries(Object.entries(values.routeReasoningProfiles as Record<string, string>).map(([route, id]) => {
      const saved = current.routeAssignments[route];
      if (saved?.activeProfile.id === id) return [route, saved];
      const builtIn = getBuiltInProfile(id);
      if (!builtIn) throw new Error('Custom profile assignment requires an exact revision in reasoningConfiguration');
      return [route, { activeProfile: getBuiltInProfileRef(id as (typeof REASONING_PROFILE_IDS)[number]) }];
    })) };
    configuration = parseReasoningConfiguration({ ...current, routeAssignments });
  } else {
    configuration = configurationFromProfileIds(values.routeReasoningProfiles as Record<string, string>, defaultRoute, groupRouting);
  }
  if (dynamicRoutes.some((route) => !configuration.routeAssignments[route])) throw new Error('Every active route requires an exact profile assignment');
  configuration = { ...configuration, fallbackRouting: values.fallbackRouting as FallbackRouting };
  const validateDefault = (scope: string, route: string, level: string): void => {
    if (!route || nativeHandles.has(route)) return;
    const profile = getRouteReasoningProfile(configuration, route);
    if (profile.reasoningMode === 'provider-default') return;
    if (!profile.supportedLevels.includes(level as never)) throw new Error(`${scope} default reasoning level is not mapped by its default route profile`);
  };
  validateDefault('Global', defaultRoute.route, defaultRoute.reasoning);
  for (const group of groupRouting) if (group.routes.length > 0) validateDefault(`Group ${group.accessGroup}`, group.defaultRoute, group.reasoning);
  if (configuration.fallbackRouting?.enabled) validateDefault('Fallback', configuration.fallbackRouting.defaultRoute, configuration.fallbackRouting.reasoning);

  if (current) configuration = validateReasoningConfigurationUpdate(current, configuration);
  const routeChecks = (values.routeChecks ?? {}) as Record<string, string | null>;
  const identity = (assignment: ReasoningConfiguration['routeAssignments'][string]) => ({
    activeProfile: assignment.activeProfile, routeVersion: assignment.routeVersion,
    legs: assignment.legs?.map(({ evidence: _advisory, ...leg }) => leg),
  });
  const routeAssignments = Object.fromEntries(Object.entries(configuration.routeAssignments).map(([route, assignment]) => {
    const { verification: _untrusted, ...submitted } = assignment;
    const saved = current?.routeAssignments[route];
    const sameProfile = saved && canonicalJson(saved.activeProfile) === canonicalJson(submitted.activeProfile);
    const draft = sameProfile ? {
      ...submitted,
      ...(submitted.routeVersion ? {} : saved.routeVersion ? { routeVersion: saved.routeVersion } : {}),
      ...(submitted.legs ? {} : saved.legs ? { legs: saved.legs } : {}),
    } : submitted;
    const verification = routeChecks[route] !== null && saved && canonicalJson(identity(saved)) === canonicalJson(identity(draft)) ? saved.verification : undefined;
    return [route, { ...draft, ...(verification && { verification }) }];
  }));
  const connection = await resolveGatewayConnection(env, { gatewayUrl: values.gatewayUrl as string, gatewayId: (values.gatewayId as string) || undefined, replacementToken: values.replacementToken as string });
  if ((values.replacementToken as string).trim() && !(await getOrImportKey(env))) throw new Error('Encryption key unavailable; cannot safely replace AI Gateway credentials');
  const checkedRoutes = [...new Set([...dynamicRoutes, ...Object.keys(routeChecks).filter((route) => typeof routeChecks[route] === 'string')])];
  for (const route of checkedRoutes) {
    const assignment = routeAssignments[route];
    if (!assignment) throw new Error(`Route ${route} check requires an exact profile assignment`);
    const profile = getRouteReasoningProfile(configuration, route);
    let verification = assignment.verification;
    const checkId = routeChecks[route];
    const inventory = await loadCheckedRouteInventory(connection, route, assignmentBackendDescriptions(assignment));
    if (!verificationMatches(verification, profile, connection, inventory)) {
      const saved = current?.routeAssignments[route];
      const unchanged = saved && canonicalJson(identity(saved)) === canonicalJson(identity(assignment));
      verification = checkId !== null && unchanged ? rebindVerificationConnection(saved.verification, profile, connection, inventory) ?? undefined : undefined;
    }
    // Retained server authority is independent of a temporary draft receipt.
    // Explicit clearing and identity changes still require fresh authority.
    if (typeof checkId === 'string') {
      let receipt;
      try { receipt = await readRouteCheck(env.KV, checkId); }
      catch (error) {
        if (!verification) throw new Error(`Route ${route}: ${error instanceof Error ? error.message : 'Check receipt unavailable'}`);
      }
      if (receipt) {
        if (receipt.route !== route) throw new Error(`Route ${route} check receipt does not match its route`);
        verification = verificationMatches(receipt.verification, profile, connection, inventory) ? receipt.verification : undefined;
      }
    }
    if (!verification) throw new Error(`Route ${route} requires a successful check for its exact profile, gateway, and inventory`);
    if (assignment.routeVersion && assignment.routeVersion !== inventory.inventory.versionId) throw new Error(`Route ${route} inventory is stale`);
    for (const leg of assignment.legs ?? []) {
      const model = inventory.inventory.models.find((model) => model.nodeId === leg.nodeId);
      if (!model || model.provider !== leg.provider || model.model !== leg.declaredModel) throw new Error(`Route ${route} backend identity is stale`);
    }
    routeAssignments[route] = { ...assignment, routeVersion: inventory.inventory.versionId, verification };
  }
  return parseReasoningConfiguration({ ...configuration, routeAssignments });
}

export async function readNativeTargetViews(
  env: Env,
  reasoningConfiguration: ReasoningConfiguration,
  inventory: 'live' | 'stored' = 'live',
): Promise<Array<Record<string, unknown>>> {
  const storedNativeTargets = await env.KV.get(SETUP_KEYS.NATIVE_AI_TARGETS);
  let nativeTargets;
  try { nativeTargets = parseNativeAiTargets(storedNativeTargets); }
  catch { return []; }
  if (nativeTargets.targets.length === 0 || inventory === 'stored') return nativeTargets.targets.map((target) => sanitizeNativeTarget(target));
  const gateway = await resolveGatewayConnection(env);
  let currentProviders: Awaited<ReturnType<typeof listNativeProviderConfigs>> = [];
  let customProviders = new Set<string>();
  let customProviderCatalogReady = false;
  try {
    const coordinates = gatewayCoordinates(gateway);
    if (coordinates && gateway.token) {
      currentProviders = await listNativeProviderConfigs(coordinates.accountId, coordinates.gatewayId, gateway.token);
      try { customProviders = await listCustomProviderSlugs(coordinates.accountId, gateway.token); customProviderCatalogReady = true; }
      catch { /* Custom targets remain stale. */ }
    }
  } catch { /* Provider status is reported as stale without hiding saved targets. */ }
  return nativeTargets.targets.map((target) => {
    let current = false;
    try {
      const selected = selectNativeProviderConfig(currentProviders, target.provider);
      const alias = selected?.alias;
      const profile = getProfileForRef(reasoningConfiguration, target.profileRef);
      const builtInProvider = ['aws-bedrock', 'google-ai-studio', 'openai'].includes(target.provider);
      const classificationCurrent = customProviderCatalogReady
        ? customProviders.has(target.provider) === Boolean(target.customProvider)
        : builtInProvider && !target.customProvider;
      current = Boolean(selected && selected.id === target.providerConfigId && alias === target.providerConfigAlias
        && classificationCurrent && nativeVerificationMatches(target, gateway, profile));
    } catch { /* Missing profile or ambiguous provider keeps this target stale. */ }
    return sanitizeNativeTarget(target, current);
  });
}

async function readCurrentConfigurationValues(
  env: Env,
  section: ConfigurationSection,
  mode: AdministrationMode,
  nativeInventory: 'live' | 'stored' = 'live',
): Promise<ConfigurationValues> {
  switch (section) {
    case 'access': {
      const users = await getAllUsers(env.KV);
      const adminUsers = users.filter((user) => user.role === 'admin').map((user) => user.email).sort();
      if (mode === 'enterprise') {
        return {
          adminUsers,
          userAccessGroups: parseAccessGroups(await env.KV.get(SETUP_KEYS.ENTERPRISE_ACCESS_GROUP)).sort(),
          adminAccessGroups: parseAccessGroups(await env.KV.get(SETUP_KEYS.ENTERPRISE_ADMIN_ACCESS_GROUP)).sort(),
        };
      }
      return { adminUsers, allowedUsers: users.map((user) => user.email).sort() };
    }
    case 'domain':
      return { customDomain: (await env.KV.get(SETUP_KEYS.CUSTOM_DOMAIN)) ?? '' };
    case 'aiRouting': {
      const storedRouteSettings = await env.KV.get(SETUP_KEYS.ROUTE_CONTEXT_WINDOWS);
      const rawRouteSettings = parseJson(storedRouteSettings, storedRouteSettings ?? {});
      const routeSettings = parseRouteSettings(rawRouteSettings);
      const defaultRoute = parseJson(await env.KV.get(SETUP_KEYS.DEFAULT_ROUTE), null);
      const groupRouting = parseJson(await env.KV.get(SETUP_KEYS.GROUP_ROUTING), {});
      const storedReasoning = await env.KV.get(SETUP_KEYS.REASONING_CONFIGURATION);
      let reasoningConfiguration: ReasoningConfiguration;
      let reasoningMigration: unknown;
      if (storedReasoning) {
        reasoningConfiguration = parseReasoningConfiguration(storedReasoning);
      } else {
        const migration = migrateLegacyReasoningAssignments({
          routeSettings: rawRouteSettings,
          defaults: {
            global: defaultRoute as { route?: unknown; reasoning?: unknown } | null,
            groups: groupRouting as Record<string, { defaultRoute?: unknown; reasoning?: unknown }>,
          },
        });
        reasoningConfiguration = migration.proposed;
        reasoningMigration = { persisted: false, errors: migration.errors };
      }
      return {
        gatewayUrl: (await env.KV.get(SETUP_KEYS.AIG_GATEWAY_URL)) || env.AIG_GATEWAY_URL || '',
        gatewayId: (await env.KV.get(SETUP_KEYS.AIG_GATEWAY_ID)) || env.AIG_GATEWAY_ID || '',
        dynamicRoutes: parseJson(await env.KV.get(SETUP_KEYS.DYNAMIC_ROUTES), []),
        nativeTargets: await readNativeTargetViews(env, reasoningConfiguration, nativeInventory),
        defaultRoute,
        routeContextWindows: routeSettings.contextWindows,
        routeReasoningProfiles: Object.fromEntries(Object.entries(reasoningConfiguration.routeAssignments).map(([route, assignment]) => [route, assignment.activeProfile.id])),
        reasoningConfiguration,
        fallbackRouting: reasoningConfiguration.fallbackRouting ?? { enabled: false },
        ...(reasoningMigration !== undefined && { reasoningMigration }),
        groupRouting,
      };
    }
    case 'codingAgents':
      return { activeAgents: CONFIGURABLE_ENTERPRISE_AGENTS.filter((agent) => installedAgents(env).includes(agent)) };
    case 'browserRendering':
      return { accountId: (await env.KV.get(SETUP_KEYS.BROWSER_RENDER_ACCOUNT_ID)) ?? '' };
    case 'securityEgress': {
      let jwtStamping;
      try { jwtStamping = parseJwtStampingPolicy(await env.KV.get(SETUP_KEYS.OPERATOR_JWT_STAMPING, 'json')); }
      catch { jwtStamping = { mode: 'off' as const, destinations: [] as [] }; }
      return { strictGatewayEgress: (await env.KV.get(SETUP_KEYS.STRICT_EGRESS)) === 'active', jwtStamping };
    }
    case 'dataGovernance':
      return {
        ...(mode === 'enterprise' && {
          governedMode: (await env.KV.get(SETUP_KEYS.R2_SSE_DISABLED)) === 'active',
          viewOnlyStorage: (await env.KV.get(SETUP_KEYS.DOWNLOADS_DISABLED)) === 'active',
        }),
        syncPolicyMode: await readSyncPolicyMode(env.KV),
      };
    case 'managedEnvironment':
      return parseJson(await env.KV.get(SETUP_KEYS.MANAGED_ENVIRONMENT_CONFIG), { enabled: false }) as ConfigurationValues;
    case 'github':
      return {
        providerType: (await env.KV.get(SETUP_KEYS.GITHUB_PROVIDER_TYPE)) ?? 'app',
        appClientId: (await env.KV.get(SETUP_KEYS.GITHUB_APP_CLIENT_ID)) ?? '',
        oauthClientId: (await env.KV.get(SETUP_KEYS.GITHUB_OAUTH_CLIENT_ID)) ?? '',
        signInUrl: (await readGithubSignInUrl(env)) ?? '',
        customScopes: await env.KV.get(SETUP_KEYS.GITHUB_OAUTH_CUSTOM_SCOPES),
      };
    case 'cloudflareConnection':
      return {
        clientId: (await env.KV.get(SETUP_KEYS.CLOUDFLARE_OAUTH_CLIENT_ID)) ?? '',
        customScopes: await env.KV.get(SETUP_KEYS.CLOUDFLARE_OAUTH_CUSTOM_SCOPES),
        allowedAccountIds: await readCloudflareOAuthAccountIds(env.USAGE_DB),
      };
    case 'usageReports':
      return parseJson(await env.KV.get(ADMIN_CONFIGURATION_KEYS.USAGE_REPORT_SETTINGS), { enabled: false }) as ConfigurationValues;
  }
}

async function hasUsableOAuthSecret(env: Env, key: string, replacement: string): Promise<boolean> {
  if (replacement.trim()) return true; // The existing encryption-key check covers replacement writes.
  const saved = await readCredentialValue<{ secret?: unknown }>(env.KV, key, await getOrImportKey(env));
  return typeof saved?.secret === 'string' && Boolean(saved.secret.trim());
}

export interface PreviewValidationResult {
  values?: ConfigurationValues;
  fieldErrors?: Record<string, string[]>;
}

export async function validateConfigurationValues(
  env: Env,
  section: ConfigurationSection,
  mode: AdministrationMode,
  rawValues: unknown,
  initiatedBy?: string,
): Promise<PreviewValidationResult> {
  const schema = section === 'dataGovernance' && mode !== 'enterprise'
    ? syncOnlyGovernanceSchema : sectionSchemas[section];
  const parsed = schema.safeParse(rawValues);
  if (!parsed.success) return { fieldErrors: parsed.error.flatten().fieldErrors as Record<string, string[]> };
  let values: ConfigurationValues;
  try {
    values = normalizeValues(section, mode, parsed.data);
    if (section === 'github' && typeof values.signInUrl === 'string' && values.signInUrl) {
      const url = parseGithubSignInUrl(env, values.signInUrl);
      if (!url) return { fieldErrors: { signInUrl: ['Enter an HTTPS URL with an organization or SSO path on the configured GitHub host, without credentials, query, or fragment.'] } };
      values.signInUrl = url;
    }
    // Older clients omit this field while editing the other governance controls.
    // Omission preserves the saved mode; only absent storage selects Exclude.
    if (section === 'dataGovernance' && values.syncPolicyMode === undefined) {
      values.syncPolicyMode = await readSyncPolicyMode(env.KV);
    }
  } catch (error) {
    return { fieldErrors: { settings: [error instanceof Error ? error.message : 'Invalid settings'] } };
  }

  if (section === 'access') {
    const admins = values.adminUsers as string[];
    if (initiatedBy && !admins.includes(initiatedBy.trim().toLowerCase())) {
      return { fieldErrors: { adminUsers: ['You cannot remove yourself from the administrator list'] } };
    }
    if (mode !== 'enterprise' && !admins.every((admin) => (values.allowedUsers as string[]).includes(admin))) {
      return { fieldErrors: { adminUsers: ['Every administrator must also be an allowed user'] } };
    }
    if (mode === 'enterprise') {
      const routing = parseJson(await env.KV.get(SETUP_KEYS.GROUP_ROUTING), {});
      const routingOwners = routing !== null && typeof routing === 'object' && !Array.isArray(routing)
        ? Object.keys(routing as Record<string, unknown>)
        : [];
      const userGroups = values.userAccessGroups as string[];
      if (routingOwners.some((owner) => !userGroups.includes(owner))) {
        return { fieldErrors: { userAccessGroups: ['Access groups that own routing policies cannot be removed'] } };
      }
    }
  }
  if (section === 'aiRouting') {
    try {
      const reasoningConfiguration = await normalizeAiReasoningConfiguration(env, values);
      const storedWindows = parseRouteSettings(parseJson(await env.KV.get(SETUP_KEYS.ROUTE_CONTEXT_WINDOWS), {})).contextWindows;
      const windows = { ...storedWindows, ...(values.routeContextWindows as Record<string, number>) };
      const routeContextWindows = Object.fromEntries(Object.keys(reasoningConfiguration.routeAssignments).flatMap((route) => windows[route] ? [[route, windows[route]]] : []));
      values = { ...values, reasoningConfiguration, routeContextWindows };
      delete values.routeReasoningProfiles;
      if (values.nativeTargets !== undefined) {
        const drafts = values.nativeTargets as unknown[];
        const current = parseNativeAiTargets(await env.KV.get(SETUP_KEYS.NATIVE_AI_TARGETS));
        if (drafts.length === 0) values.nativeTargets = { schemaVersion: 1, targets: [] };
        else {
          const gateway = await resolveGatewayConnection(env, { gatewayUrl: values.gatewayUrl as string, gatewayId: (values.gatewayId as string) || undefined, replacementToken: values.replacementToken as string });
          const coordinates = gatewayCoordinates(gateway);
          if (!coordinates || !gateway.token) throw new Error('Native targets require a connected account AI Gateway');
          const savedCoordinates = gatewayCoordinates(await resolveGatewayConnection(env));
          const equivalentCoordinates = Boolean(savedCoordinates && canonicalJson(savedCoordinates) === canonicalJson(coordinates));
          const parsedDrafts = z.array(nativeTargetDraftSchema).max(64).parse(drafts);
          const providerNames = new Set(parsedDrafts.map((draft) => draft.provider));
          const [providerConfigs, customProviders] = await Promise.all([
            listNativeProviderConfigs(coordinates.accountId, coordinates.gatewayId, gateway.token),
            listCustomProviderSlugsForProviders(coordinates.accountId, gateway.token, providerNames),
          ]);
          const authorities: Record<string, NativeProviderAuthority> = {};
          for (const providerName of providerNames) {
            const provider = selectNativeProviderConfig(providerConfigs, providerName);
            if (!provider) throw new Error(`Native provider ${providerName} was not found`);
            authorities[providerName] = {
              id: provider.id, ...(provider.alias && { alias: provider.alias }), customProvider: customProviders.has(providerName),
            };
          }
          const validProfileRefs = new Set(parsedDrafts.map((draft) => {
            try {
              const profile = getProfileForRef(reasoningConfiguration, draft.profileRef);
              return nativeProfileRefKey({ id: profile.id, revision: profile.revision, hash: profile.hash });
            } catch (error) {
              if (!preservesDisabledNativeTarget(draft, current.targets.find((target) => target.id === draft.id))) throw error;
              return nativeProfileRefKey(draft.profileRef);
            }
          }));
          const checks = (values.nativeChecks ?? {}) as Record<string, string | null>;
          const retained = reconcileNativeTargets(parsedDrafts.filter((draft) => current.targets.some((target) => target.id === draft.id)), current, authorities, validProfileRefs);
          const receipts = new Map<string, Awaited<ReturnType<typeof readNativeTargetCheck>>>();
          for (const [targetId, checkId] of Object.entries(checks)) if (typeof checkId === 'string') {
            const target = retained.targets.find((candidate) => candidate.id === targetId);
            let retainedAuthority = false;
            if (target?.verification) {
              const profile = getProfileForRef(reasoningConfiguration, target.profileRef);
              retainedAuthority = nativeVerificationMatches(target, gateway, profile)
                || Boolean(equivalentCoordinates && rebindNativeVerificationConnection(target, gateway, profile));
            }
            let receipt;
            try { receipt = await readNativeTargetCheck(env.KV, checkId); }
            catch {
              if (retainedAuthority) continue;
              const label = parsedDrafts.find((draft) => draft.id === targetId)?.label ?? targetId;
              throw new Error(`Native target ${label}: check receipt unavailable or expired. Retry Save, or use Advanced to verify the selected profile or explicitly Mark as verified, then review and Save again.`);
            }
            if (receipt.targetId !== targetId) throw new Error('Native target check receipt is stale');
            receipts.set(receipt.targetId, receipt);
          }
          let document = reconcileNativeTargets(parsedDrafts, current, authorities, validProfileRefs, new Set(receipts.keys()));
          document = { ...document, targets: document.targets.map((target) => {
            const checkId = checks[target.id];
            if (checkId === null) return { ...target, verification: undefined };
            const receipt = receipts.get(target.id);
            if (!receipt) return target;
            const candidate = { ...target, verification: receipt.verification };
            if (!nativeVerificationMatches(candidate, gateway, getProfileForRef(reasoningConfiguration, candidate.profileRef))) throw new Error('Native target check receipt is stale');
            return candidate;
          }) };
          document = { ...document, targets: document.targets.map((target) => {
            if (!target.enabled) return target;
            const profile = getProfileForRef(reasoningConfiguration, target.profileRef);
            if (nativeVerificationMatches(target, gateway, profile)) return target;
            const verification = equivalentCoordinates ? rebindNativeVerificationConnection(target, gateway, profile) : null;
            if (!verification) throw new Error(`Native target ${target.label} must be verified before it can be enabled`);
            return { ...target, verification };
          }) };
          values.nativeTargets = document;
        }
      }
      delete values.nativeChecks;
    } catch (error) {
      return { fieldErrors: { reasoningConfiguration: [error instanceof Error ? error.message : 'Invalid reasoning configuration'] } };
    }
    const hasSavedToken = Boolean(await env.KV.get(SETUP_KEYS.AIG_TOKEN));
    const replacing = Boolean((values.replacementToken as string).trim());
    if (!(values.gatewayUrl as string).trim() || (!replacing && !hasSavedToken && !env.AIG_TOKEN)) {
      return { fieldErrors: { credentials: ['AI Gateway URL and API token are required'] } };
    }
  }
  if (section === 'browserRendering') {
    const accountId = (values.accountId as string).trim();
    const hasToken = Boolean((values.replacementToken as string).trim()) || Boolean(await env.KV.get(SETUP_KEYS.BROWSER_RENDER_TOKEN));
    if (Boolean(accountId) !== hasToken) {
      return { fieldErrors: { credentials: ['Browser Run requires both account ID and API token'] } };
    }
  }
  if (section === 'codingAgents') {
    const installed = installedAgents(env);
    if (!(values.activeAgents as string[]).every((agent) => installed.includes(agent as never))) {
      return { fieldErrors: { activeAgents: ['Active coding agents must be installed'] } };
    }
  }
  if (section === 'securityEgress') {
    if (values.strictGatewayEgress === true && !env.EGRESS) {
      return { fieldErrors: { strictGatewayEgress: ['Strict Gateway egress requires the EGRESS binding'] } };
    }
    if (values.strictGatewayEgress === false) {
      const snapshot = await readManagedEnvironmentSnapshot(env);
      if ((snapshot.config?.resourcePolicy ?? 'mutable') !== 'mutable') {
        return { fieldErrors: { strictGatewayEgress: ['Strict Gateway egress is required by the managed resource policy'] } };
      }
    }
  }
  if (section === 'github') {
    if (typeof values.customScopes === 'string') {
      const deploymentOAuth = env.OAUTH_CLIENT_ID && env.OAUTH_CLIENT_SECRET
        && !(env.GITHUB_APP_CLIENT_ID && env.GITHUB_APP_CLIENT_SECRET);
      const usableClient = deploymentOAuth || (values.oauthClientId
        && await hasUsableOAuthSecret(env, SETUP_KEYS.GITHUB_OAUTH_CLIENT_SECRET, values.oauthReplacementSecret as string));
      if (values.providerType !== 'oauth' || !usableClient) {
        return { fieldErrors: { customScopes: ['Configure a GitHub OAuth App with a usable secret, or enter a replacement secret.'] } };
      }
    }
    const replacing = Boolean((values.appReplacementSecret as string).trim() || (values.oauthReplacementSecret as string).trim());
    if (replacing && !(await getOrImportKey(env))) {
      return { fieldErrors: { credentials: ['ENCRYPTION_KEY is required to replace GitHub credentials'] } };
    }
  }
  if (section === 'cloudflareConnection' && typeof values.customScopes === 'string'
    && (!values.clientId || !(await hasUsableOAuthSecret(env, SETUP_KEYS.CLOUDFLARE_OAUTH_CLIENT_SECRET, values.replacementSecret as string)))) {
    return { fieldErrors: { customScopes: ['Configure a Cloudflare OAuth client with a usable secret, or enter a replacement secret.'] } };
  }
  if (section === 'cloudflareConnection' && (values.replacementSecret as string).trim() && !(await getOrImportKey(env))) {
    return { fieldErrors: { credentials: ['ENCRYPTION_KEY is required to replace Cloudflare credentials'] } };
  }
  if (section === 'managedEnvironment') {
    if (values.enabled === true && (values.personalAccessToken as string).trim() && !(await getOrImportKey(env))) {
      return { fieldErrors: { personalAccessToken: ['ENCRYPTION_KEY is required to replace the repository token'] } };
    }
    const snapshot = await readManagedEnvironmentSnapshot(env);
    const currentPolicy = snapshot.config?.resourcePolicy ?? 'mutable';
    const requestedPolicy = resolveManagedResourcePolicy(values as never, currentPolicy);
    if (requestedPolicy !== 'mutable') {
      const strictEgress = (await env.KV.get(SETUP_KEYS.STRICT_EGRESS)) === 'active';
      if (mode !== 'enterprise' || !strictEgress || !env.EGRESS) {
        return { fieldErrors: { immutableResources: ['Immutable managed resources require Enterprise Mode and Strict Gateway Egress'] } };
      }
    }
  }
  return { values };
}

function same(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

// Compare the same editable semantics on both sides without revalidating saved authority.
// Policy order is significant: the first matching group wins, including empty policies.
function aiRoutingComparison(values: ConfigurationValues): ConfigurationValues {
  const policy = (value: Record<string, unknown>) => ({
    routes: value.routes ?? [], defaultRoute: value.defaultRoute ?? '', reasoning: value.reasoning ?? 'off',
    ...(value.allowPersonalPiProviders === true && { allowPersonalPiProviders: true }),
    ...(value.piDefaultSource === 'pi-native' && { piDefaultSource: 'pi-native' }),
  });
  const groups = Array.isArray(values.groupRouting)
    ? values.groupRouting as Array<Record<string, unknown>>
    : Object.entries((values.groupRouting ?? {}) as Record<string, Record<string, unknown>>)
      .map(([accessGroup, value]) => ({ ...value, accessGroup }));
  const configuration = values.reasoningConfiguration as Record<string, unknown>;
  const fallback = (values.fallbackRouting ?? configuration?.fallbackRouting ?? { enabled: false }) as Record<string, unknown>;
  const fallbackRouting = fallback.enabled ? { enabled: true, ...policy(fallback) } : { enabled: false };
  return {
    ...values,
    defaultRoute: values.defaultRoute ?? { route: '', reasoning: 'off' },
    groupRouting: groups.map((group) => ({ accessGroup: group.accessGroup, ...policy(group) })),
    fallbackRouting,
    ...(configuration && { reasoningConfiguration: { ...configuration, fallbackRouting } }),
  };
}

export async function buildConfigurationPreview(
  env: Env,
  section: ConfigurationSection,
  mode: AdministrationMode,
  baseRevision: number,
  currentRevision: number,
  values: ConfigurationValues,
): Promise<ConfigurationPreview> {
  const emptyNativeSubmission = section === 'aiRouting' && values.nativeTargets !== undefined
    && parseNativeAiTargets(values.nativeTargets).targets.length === 0;
  const saved = await readCurrentConfigurationValues(env, section, mode, emptyNativeSubmission ? 'stored' : 'live');
  const current = section === 'aiRouting' ? aiRoutingComparison(saved) : saved;
  const proposed = section === 'aiRouting' ? aiRoutingComparison(values) : values;
  const secretFields = new Set(SECRET_FIELDS[section] ?? []);
  const changes: ConfigurationChange[] = [];
  if (section === 'usageReports' && current.rate !== undefined && proposed.rate === undefined) {
    changes.push({ field: 'rate', before: current.rate, after: null });
  }
  for (const [field, after] of Object.entries(proposed)) {
    if (section === 'aiRouting' && (field === 'routeChecks' || field === 'nativeChecks')) continue;
    if (secretFields.has(field)) {
      const willReplace = typeof after === 'string' && after.trim().length > 0;
      if (section !== 'aiRouting' || willReplace) changes.push({ field, secret: { willReplace } });
    } else {
      const safeAfter = field === 'nativeTargets' ? parseNativeAiTargets(after).targets.map((target) => sanitizeNativeTarget(target, Boolean(target.verification))) : after;
      const equal = section === 'aiRouting' ? canonicalJson(current[field]) === canonicalJson(safeAfter) : same(current[field], safeAfter);
      if (!equal) changes.push({ field, ...(current[field] !== undefined && { before: current[field] }), after: safeAfter });
    }
  }

  const tasks = section === 'access'
    ? mode === 'enterprise'
      ? [
          { id: 'store_access_users', dependsOn: [] },
          { id: 'configure_access_groups', dependsOn: ['store_access_users'] },
          { id: 'create_access_app', dependsOn: ['configure_access_groups'] },
        ]
      : mode === 'onboarding' || mode === 'saas'
        ? TASKS.access.slice(0, 1)
        : TASKS.access
    : section === 'dataGovernance' && mode !== 'enterprise'
      ? [{ id: 'configure_sync_policy', dependsOn: [] }]
      : TASKS[section];
  const warnings = section === 'aiRouting'
    ? reasoningConfigurationWarnings(values.reasoningConfiguration as ReasoningConfiguration, values.dynamicRoutes as string[])
    : section === 'securityEgress' && (values.jwtStamping as { mode?: string }).mode === 'all'
      ? [{ code: 'jwt_stamping_all_disclosure', message: 'All sends the invoking human Access assertion to every otherwise allowed HTTPS destination; recipients may echo or disclose it.' }]
      : [];
  return {
    section,
    baseRevision,
    currentRevision,
    changes,
    tasks: tasks.map((task) => ({ ...task, dependsOn: [...task.dependsOn] })),
    warnings,
    exclusions: SETUP_ONLY_TASKS.filter((task) => !tasks.some((selected) => selected.id === task)),
  };
}

interface ConfigurationExecutionContext {
  mode: AdministrationMode;
  requestUrl: string;
  resultingRevision: number;
}

async function requireCloudflareSetupContext(env: Env): Promise<{ token: string; accountId: string }> {
  const token = env.CLOUDFLARE_API_TOKEN;
  const accountId = await env.KV.get(SETUP_KEYS.ACCOUNT_ID);
  if (!token || !accountId) throw new Error('Cloudflare setup context unavailable');
  return { token, accountId };
}

async function storeAccessUsers(
  env: Env,
  values: ConfigurationValues,
  mode: AdministrationMode,
  workerName: string,
): Promise<void> {
  const admins = values.adminUsers as string[];
  const allowed = mode === 'enterprise' ? admins : values.allowedUsers as string[];
  const adminSet = new Set(admins);
  await Promise.all(allowed.map(async (email) => {
    const existing = await env.KV.get<Record<string, unknown>>(`user:${email}`, 'json');
    const role = adminSet.has(email) ? 'admin' : 'user';
    await env.KV.put(`user:${email}`, JSON.stringify({
      ...existing,
      addedBy: 'administration',
      addedAt: typeof existing?.addedAt === 'string' ? existing.addedAt : new Date().toISOString(),
      role,
      ...(mode === 'saas' && { accessTier: 'unlimited', subscriptionTier: 'unlimited' }),
      ...(mode !== 'saas' && role === 'admin' && { accessTier: 'advanced', subscriptionTier: 'unlimited' }),
    }));
    if (role === 'admin') {
      const bucketName = await resolveBucketName(env, email, workerName);
      const preferencesKey = getPreferencesKey(bucketName);
      if (await env.KV.get(preferencesKey) === null) {
        await env.KV.put(preferencesKey, JSON.stringify({ sessionMode: 'advanced' }));
      }
    }
    if (env.USAGE_DB) {
      await reactivateUsageUser(env.USAGE_DB, email).catch(() => {});
    }
  }));
}

type AiRoutingSettingKey = typeof SETUP_KEYS.DYNAMIC_ROUTES | typeof SETUP_KEYS.DEFAULT_ROUTE
  | typeof SETUP_KEYS.ROUTE_CONTEXT_WINDOWS | typeof SETUP_KEYS.NATIVE_AI_TARGETS
  | typeof SETUP_KEYS.REASONING_CONFIGURATION | typeof SETUP_KEYS.GROUP_ROUTING;
export type AiRoutingSettingWrite = readonly [AiRoutingSettingKey, string | null | undefined];

/** Shared persistence tail; callers must finish validation and serialization before writing. */
export async function persistAiRoutingSettings(kv: KVNamespace, writes: readonly AiRoutingSettingWrite[]): Promise<void> {
  for (const [key, value] of writes) {
    if (value === undefined) continue;
    if (value === null) await kv.delete(key);
    else await kv.put(key, value);
  }
}

export async function executeConfigurationTask(
  env: Env,
  taskId: string,
  values: ConfigurationValues,
  context: ConfigurationExecutionContext,
): Promise<void> {
  const workerName = getWorkerNameFromHostname(context.requestUrl, env.CLOUDFLARE_WORKER_NAME);
  switch (taskId) {
    case 'store_access_users':
      await storeAccessUsers(env, values, context.mode, workerName);
      return;
    case 'configure_access_groups': {
      const userGroups = (values.userAccessGroups as string[]).join(',');
      const adminGroups = (values.adminAccessGroups as string[]).join(',');
      if (userGroups) await env.KV.put(SETUP_KEYS.ENTERPRISE_ACCESS_GROUP, userGroups);
      else await env.KV.delete(SETUP_KEYS.ENTERPRISE_ACCESS_GROUP);
      if (adminGroups) await env.KV.put(SETUP_KEYS.ENTERPRISE_ADMIN_ACCESS_GROUP, adminGroups);
      else await env.KV.delete(SETUP_KEYS.ENTERPRISE_ADMIN_ACCESS_GROUP);
      return;
    }
    case 'configure_custom_domain': {
      const { token, accountId } = await requireCloudflareSetupContext(env);
      const customDomain = values.customDomain as string;
      await handleConfigureCustomDomain(token, accountId, customDomain, context.requestUrl, [], workerName);
      await env.KV.put(SETUP_KEYS.CUSTOM_DOMAIN, customDomain);
      return;
    }
    case 'create_access_app': {
      if (isSessionOidcMode(env) && env.OAUTH_CLIENT_ID) return;
      const { token, accountId } = await requireCloudflareSetupContext(env);
      const access = 'adminUsers' in values
        ? values
        : await readCurrentConfigurationValues(env, 'access', context.mode);
      const customDomain = typeof values.customDomain === 'string'
        ? values.customDomain
        : await env.KV.get(SETUP_KEYS.CUSTOM_DOMAIN);
      if (!customDomain) throw new Error('Custom domain unavailable');
      const admins = access.adminUsers as string[];
      const allowed = context.mode === 'enterprise' ? admins : access.allowedUsers as string[];
      await handleCreateAccessApp(
        token,
        accountId,
        customDomain,
        allowed,
        admins,
        [],
        env.KV,
        workerName,
        context.mode === 'saas',
        context.mode === 'enterprise',
      );
      return;
    }
    case 'configure_model_routing': {
      const dynamicRoutesJson = JSON.stringify(values.dynamicRoutes);
      const defaultRouteJson = values.defaultRoute ? JSON.stringify(values.defaultRoute) : null;
      const windows = values.routeContextWindows as Record<string, number>;
      const routeSettings = serializeRouteSettings(windows);
      const routeSettingsJson = Object.keys(routeSettings).length ? JSON.stringify(routeSettings) : null;
      let nativeTargetsJson: string | undefined;
      if (values.nativeTargets !== undefined) {
        const document = parseNativeAiTargets(values.nativeTargets);
        if (document.targets.length > 0) {
          const gateway = await resolveGatewayConnection(env);
          const coordinates = gatewayCoordinates(gateway);
          if (!coordinates || !gateway.token) throw new Error('Native targets require a connected account AI Gateway');
          const [providerConfigs, customProviders] = await Promise.all([
            listNativeProviderConfigs(coordinates.accountId, coordinates.gatewayId, gateway.token),
            listCustomProviderSlugsForProviders(
              coordinates.accountId,
              gateway.token,
              new Set(document.targets.map((target) => target.provider)),
            ),
          ]);
          const reasoningConfiguration = values.reasoningConfiguration !== undefined
            ? parseReasoningConfiguration(values.reasoningConfiguration) : await readReasoningConfiguration(env.KV);
          for (const target of document.targets) if (target.enabled) {
            const provider = selectNativeProviderConfig(providerConfigs, target.provider);
            const alias = provider?.alias;
            let profile;
            try { profile = getProfileForRef(reasoningConfiguration, target.profileRef); } catch { throw new Error(`Native target ${target.label} profile is unavailable`); }
            if (!provider || target.providerConfigId !== provider.id || target.providerConfigAlias !== alias
              || customProviders.has(target.provider) !== Boolean(target.customProvider) || !nativeVerificationMatches(target, gateway, profile)) {
              throw new Error(`Native target ${target.label} is no longer authorized`);
            }
          }
        }
        nativeTargetsJson = serializeNativeAiTargets(document);
      }
      const submittedGroups = values.groupRouting;
      const groups = Array.isArray(submittedGroups)
        ? Object.fromEntries((submittedGroups as Array<Record<string, unknown>>).map((group) => [
            group.accessGroup as string,
            { routes: group.routes, defaultRoute: group.defaultRoute, reasoning: group.reasoning,
              ...(typeof group.allowPersonalPiProviders === 'boolean' && { allowPersonalPiProviders: group.allowPersonalPiProviders }),
              ...(group.piDefaultSource !== undefined && { piDefaultSource: group.piDefaultSource }),
              ...(Array.isArray(group.targets) ? { targets: group.targets } : {}), ...(group.defaultTarget ? { defaultTarget: group.defaultTarget } : {}) },
          ]))
        : submittedGroups as Record<string, unknown>;
      const groupsJson = Object.keys(groups).length ? JSON.stringify(groups) : null;
      const reasoningJson = values.reasoningConfiguration !== undefined ? serializeReasoningConfiguration(values.reasoningConfiguration) : undefined;

      await persistAiRoutingSettings(env.KV, [
        [SETUP_KEYS.DYNAMIC_ROUTES, dynamicRoutesJson],
        [SETUP_KEYS.DEFAULT_ROUTE, defaultRouteJson],
        [SETUP_KEYS.ROUTE_CONTEXT_WINDOWS, routeSettingsJson],
        [SETUP_KEYS.NATIVE_AI_TARGETS, nativeTargetsJson],
        [SETUP_KEYS.REASONING_CONFIGURATION, reasoningJson],
        [SETUP_KEYS.GROUP_ROUTING, groupsJson],
      ]);
      return;
    }
    case 'configure_ai_gateway': {
      const parsedGateway = parseGatewayUrl(values.gatewayUrl as string);
      if (parsedGateway?.kind === 'account-api' && !dynamicRouteSchema.safeParse(values.gatewayId).success) throw new Error('AI Gateway name is required for an account API URL');
      const token = (values.replacementToken as string).trim();
      if (token) {
        const key = await getOrImportKey(env);
        if (!key) throw new Error('Encryption key unavailable');
        await encryptAndStore(env.KV, SETUP_KEYS.AIG_TOKEN, { token }, key);
      }
      await env.KV.put(SETUP_KEYS.AIG_GATEWAY_URL, parsedGateway?.canonicalUrl ?? values.gatewayUrl as string);
      if (parsedGateway?.kind === 'account-api') await env.KV.put(SETUP_KEYS.AIG_GATEWAY_ID, values.gatewayId as string);
      else await env.KV.delete(SETUP_KEYS.AIG_GATEWAY_ID);
      return;
    }
    case 'configure_active_agents': {
      const requested = values.activeAgents as string[];
      const canonical = CONFIGURABLE_ENTERPRISE_AGENTS.filter((agent) => requested.includes(agent));
      await env.KV.put(SETUP_KEYS.ACTIVE_AGENTS, JSON.stringify(canonical));
      return;
    }
    case 'configure_browser_rendering': {
      const accountId = (values.accountId as string).trim();
      const token = (values.replacementToken as string).trim();
      if (accountId) await env.KV.put(SETUP_KEYS.BROWSER_RENDER_ACCOUNT_ID, accountId);
      if (token) {
        const key = await getOrImportKey(env);
        await encryptAndStore(env.KV, SETUP_KEYS.BROWSER_RENDER_TOKEN, { token }, key);
      }
      return;
    }
    case 'configure_strict_egress':
      await env.KV.put(SETUP_KEYS.STRICT_EGRESS, values.strictGatewayEgress === true ? 'active' : 'inactive');
      // First-time Setup reuses this task with only the legacy strict toggle;
      // preserve that caller by materializing the documented Off default.
      await env.KV.put(SETUP_KEYS.OPERATOR_JWT_STAMPING, JSON.stringify(parseJwtStampingPolicy(
        values.jwtStamping ?? { mode: 'off', destinations: [] },
      )));
      return;
    case 'configure_r2_sse':
      await env.KV.put(SETUP_KEYS.R2_SSE_DISABLED, values.governedMode === true ? 'active' : 'inactive');
      return;
    case 'configure_sync_policy':
      if (values.syncPolicyMode !== undefined) {
        await env.KV.put(SETUP_KEYS.SYNC_POLICY_MODE, syncPolicyModeSchema.parse(values.syncPolicyMode));
      }
      return;
    case 'configure_downloads_disabled':
      await env.KV.put(SETUP_KEYS.DOWNLOADS_DISABLED, values.viewOnlyStorage === true ? 'active' : 'inactive');
      return;
    case 'configure_managed_environment': {
      const { accountId } = await requireCloudflareSetupContext(env);
      await configureManagedEnvironment({
        env,
        accountId,
        workerName,
        endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
        r2Credentials: {
          R2_ACCESS_KEY_ID: env.R2_ACCESS_KEY_ID,
          R2_SECRET_ACCESS_KEY: env.R2_SECRET_ACCESS_KEY,
        },
        request: values as never,
      });
      return;
    }
    case 'configure_github': {
      await env.KV.put(SETUP_KEYS.GITHUB_PROVIDER_TYPE, values.providerType as string);
      const appClientId = (values.appClientId as string).trim();
      const oauthClientId = (values.oauthClientId as string).trim();
      if (appClientId) await env.KV.put(SETUP_KEYS.GITHUB_APP_CLIENT_ID, appClientId);
      else await env.KV.delete(SETUP_KEYS.GITHUB_APP_CLIENT_ID);
      if (oauthClientId) await env.KV.put(SETUP_KEYS.GITHUB_OAUTH_CLIENT_ID, oauthClientId);
      else await env.KV.delete(SETUP_KEYS.GITHUB_OAUTH_CLIENT_ID);
      const appSecret = (values.appReplacementSecret as string).trim();
      const oauthSecret = (values.oauthReplacementSecret as string).trim();
      if (appSecret || oauthSecret) {
        const key = await getOrImportKey(env);
        if (!key) throw new Error('Encryption key unavailable');
        if (appSecret) await encryptAndStore(env.KV, SETUP_KEYS.GITHUB_APP_CLIENT_SECRET, { secret: appSecret }, key);
        if (oauthSecret) await encryptAndStore(env.KV, SETUP_KEYS.GITHUB_OAUTH_CLIENT_SECRET, { secret: oauthSecret }, key);
      }
      if (typeof values.customScopes === 'string') await env.KV.put(SETUP_KEYS.GITHUB_OAUTH_CUSTOM_SCOPES, values.customScopes);
      else if (values.customScopes === null) await env.KV.delete(SETUP_KEYS.GITHUB_OAUTH_CUSTOM_SCOPES);
      // Setup and older clients omit this field; only an explicit blank clears it.
      if (typeof values.signInUrl === 'string') {
        if (values.signInUrl) await env.KV.put(SETUP_KEYS.GITHUB_SIGN_IN_URL, values.signInUrl);
        else await env.KV.delete(SETUP_KEYS.GITHUB_SIGN_IN_URL);
      }
      return;
    }
    case 'configure_cloudflare_connection': {
      const clientId = (values.clientId as string).trim();
      if (clientId) await env.KV.put(SETUP_KEYS.CLOUDFLARE_OAUTH_CLIENT_ID, clientId);
      else await env.KV.delete(SETUP_KEYS.CLOUDFLARE_OAUTH_CLIENT_ID);
      const secret = (values.replacementSecret as string).trim();
      if (secret) {
        const key = await getOrImportKey(env);
        if (!key) throw new Error('Encryption key unavailable');
        await encryptAndStore(env.KV, SETUP_KEYS.CLOUDFLARE_OAUTH_CLIENT_SECRET, { secret }, key);
      }
      if (typeof values.customScopes === 'string') await env.KV.put(SETUP_KEYS.CLOUDFLARE_OAUTH_CUSTOM_SCOPES, values.customScopes);
      else if (values.customScopes === null) await env.KV.delete(SETUP_KEYS.CLOUDFLARE_OAUTH_CUSTOM_SCOPES);
      if (typeof values.allowedAccountIds === 'string' || values.allowedAccountIds === null) {
        await saveCloudflareOAuthAccountIds(env.USAGE_DB, values.allowedAccountIds);
      }
      return;
    }
    case 'configure_usage_reports': {
      // Price edits advance the export revision without resetting an outstanding or already dispatched month.
      const previous = values.enabled === true
        ? await env.KV.get<StoredReportSettings>(ADMIN_CONFIGURATION_KEYS.USAGE_REPORT_SETTINGS, 'json') : null;
      const sameSchedule = previous?.enabled && previous.day === values.day && previous.hour === values.hour
        && previous.timezone === values.timezone && same(previous.recipients, values.recipients);
      const settings = { ...values, settingsRevision: context.resultingRevision,
        ...(sameSchedule && { scheduleRevision: previous.scheduleRevision ?? previous.settingsRevision }) };
      await env.KV.put(ADMIN_CONFIGURATION_KEYS.USAGE_REPORT_SETTINGS, JSON.stringify(settings));
      if (values.enabled === true && !sameSchedule) {
        const now = new Date();
        await env.KV.put(getUsageReportNextKey(context.resultingRevision), JSON.stringify({
          settingsRevision: context.resultingRevision,
          nextDeliveryAt: nextReportDelivery(values as unknown as EnabledReportSettings, now).toISOString(),
          updatedAt: now.toISOString(),
        }), { expirationTtl: 90 * 24 * 60 * 60 });
      }
      return;
    }
    default:
      throw new Error(`Unsupported configuration task: ${taskId}`);
  }
}
