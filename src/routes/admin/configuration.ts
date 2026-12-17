import { readCloudflareOAuthAccountIds } from '../../lib/cloudflare-oauth-account-policy';
import { Hono } from 'hono';
import { brandingPatch, tipsReset } from '../../lib/branding';
import { patchBranding, readBranding, resetDashboardTips } from '../../lib/branding-storage';
import { validateBrandIcon } from '../../lib/brand-icon';
import { inspectGithubProviderSource, readGithubSignInUrl } from '../../lib/github-token';
import { readSyncPolicyMode } from '../../lib/sync-policy';
import { getConfiguredMcpPortals, validateMcpPortals } from '../../lib/mcp-portals';
import type { Env } from '../../types';
import { authMiddleware, requireAdmin, type AuthVariables } from '../../middleware/auth';
import {
  applicableConfigurationSections,
  readNativeTargetViews,
  resolveAdministrationMode,
  type ConfigurationSection,
} from '../../lib/admin-configuration';
import { getAllUsers } from '../../lib/access-policy';
import { parseAccessGroups } from '../../lib/access';
import { installedAgents, CONFIGURABLE_ENTERPRISE_AGENTS, readActiveAgents } from '../../lib/agent-allowlist';
import { getManagedEnvironmentPrefill } from '../../lib/remote-curation';
import { parseRouteSettings } from '../../lib/reasoning-profiles';
import { migrateLegacyReasoningAssignments, parseReasoningConfiguration } from '../../lib/reasoning-configuration';
import { parseJwtStampingPolicy } from '../../operators/jwt-stamping';
import {
  ADMIN_CONFIGURATION_KEYS,
  getAdminConfigurationLatestKey,
  SETUP_KEYS,
} from '../../lib/kv-keys';

const app = new Hono<{ Bindings: Env; Variables: AuthVariables }>();
app.use('*', authMiddleware);

type SecretState = 'administration' | 'deployment' | 'none';

function secretState(administrationValue: string | null, deploymentValue?: string): SecretState {
  if (administrationValue) return 'administration';
  if (deploymentValue) return 'deployment';
  return 'none';
}

function parseObject(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    return value !== null && typeof value === 'object' && !Array.isArray(value)
      ? value as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}

function parseArray(raw: string | null): unknown[] {
  if (!raw) return [];
  try {
    const value: unknown = JSON.parse(raw);
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

function parseRevision(raw: string | null): number {
  if (!raw || !/^\d+$/.test(raw)) return 0;
  const value = Number(raw);
  return Number.isSafeInteger(value) ? value : 0;
}

app.get('/', requireAdmin, async (c) => {
  const mode = resolveAdministrationMode(c.env);
  const applicableSections = applicableConfigurationSections(mode);
  const latestEntries = await Promise.all(applicableSections.map(async (section) => {
    const value = parseObject(await c.env.KV.get(getAdminConfigurationLatestKey(section)));
    return [section, value] as const;
  }));

  const [
    revisionRaw,
    activeRunRaw,
    customDomain,
    allUsers,
    managedEnvironment,
    githubProviderType,
    githubAppClientId,
    githubAppClientSecret,
    githubOauthClientId,
    githubOauthClientSecret,
    githubSignInUrl,
    cloudflareOauthClientId,
    cloudflareOauthClientSecret,
    githubCustomScopes,
    cloudflareCustomScopes,
    cloudflareAllowedAccountIds,
    usageReportsRaw,
  ] = await Promise.all([
    c.env.KV.get(ADMIN_CONFIGURATION_KEYS.REVISION),
    c.env.KV.get(ADMIN_CONFIGURATION_KEYS.ACTIVE_RUN),
    c.env.KV.get(SETUP_KEYS.CUSTOM_DOMAIN),
    getAllUsers(c.env.KV),
    getManagedEnvironmentPrefill(c.env).catch(() => null),
    c.env.KV.get(SETUP_KEYS.GITHUB_PROVIDER_TYPE),
    c.env.KV.get(SETUP_KEYS.GITHUB_APP_CLIENT_ID),
    c.env.KV.get(SETUP_KEYS.GITHUB_APP_CLIENT_SECRET),
    c.env.KV.get(SETUP_KEYS.GITHUB_OAUTH_CLIENT_ID),
    c.env.KV.get(SETUP_KEYS.GITHUB_OAUTH_CLIENT_SECRET),
    readGithubSignInUrl(c.env),
    c.env.KV.get(SETUP_KEYS.CLOUDFLARE_OAUTH_CLIENT_ID),
    c.env.KV.get(SETUP_KEYS.CLOUDFLARE_OAUTH_CLIENT_SECRET),
    c.env.KV.get(SETUP_KEYS.GITHUB_OAUTH_CUSTOM_SCOPES),
    c.env.KV.get(SETUP_KEYS.CLOUDFLARE_OAUTH_CUSTOM_SCOPES),
    readCloudflareOAuthAccountIds(c.env.USAGE_DB),
    c.env.KV.get(ADMIN_CONFIGURATION_KEYS.USAGE_REPORT_SETTINGS),
  ]);

  const githubProviderSource = githubCustomScopes !== null ? await inspectGithubProviderSource(c.env) : null;
  const githubCustomScopesActive = githubProviderSource === undefined ? null : githubProviderSource === 'oauth';

  const usageReports = parseObject(usageReportsRaw);
  // Cursor ownership is internal, not an editable report setting.
  if (usageReports) delete usageReports.scheduleRevision;
  const sections: Partial<Record<ConfigurationSection, unknown>> = {
    access: {
      adminUsers: allUsers.filter((user) => user.role === 'admin').map((user) => user.email),
      ...(mode === 'default' || mode === 'onboarding'
        ? { allowedUsers: allUsers.map((user) => user.email) }
        : {}),
    },
    domain: { customDomain: customDomain ?? '' },
    managedEnvironment,
    github: {
      providerType: githubProviderType,
      appClientId: githubAppClientId ?? '',
      appClientSecretState: secretState(githubAppClientSecret, c.env.GITHUB_APP_CLIENT_SECRET),
      oauthClientId: githubOauthClientId ?? '',
      oauthClientSecretState: secretState(githubOauthClientSecret),
      signInUrl: githubSignInUrl ?? '',
      ...(githubCustomScopes !== null && { customScopes: githubCustomScopes, customScopesActive: githubCustomScopesActive }),
    },
    cloudflareConnection: {
      clientId: cloudflareOauthClientId ?? '',
      clientSecretState: secretState(cloudflareOauthClientSecret),
      ...(cloudflareCustomScopes !== null && { customScopes: cloudflareCustomScopes }),
      ...(cloudflareAllowedAccountIds !== null && { allowedAccountIds: cloudflareAllowedAccountIds }),
    },
    usageReports,
  };

  if (mode !== 'enterprise') {
    sections.dataGovernance = { syncPolicyMode: await readSyncPolicyMode(c.env.KV) };
  } else {
    const [
      enterpriseAccessGroup,
      enterpriseAdminAccessGroup,
      aigGatewayUrl,
      aigGatewayId,
      aigToken,
      browserAccountId,
      browserToken,
      strictEgress,
      jwtStampingRaw,
      r2SseDisabled,
      downloadsDisabled,
      dynamicRoutes,
      defaultRoute,
      routeContextWindows,
      reasoningConfigurationRaw,
      groupRouting,
      storedActiveAgents,
      operatorWebhookBypassStatus,
    ] = await Promise.all([
      c.env.KV.get(SETUP_KEYS.ENTERPRISE_ACCESS_GROUP),
      c.env.KV.get(SETUP_KEYS.ENTERPRISE_ADMIN_ACCESS_GROUP),
      c.env.KV.get(SETUP_KEYS.AIG_GATEWAY_URL),
      c.env.KV.get(SETUP_KEYS.AIG_GATEWAY_ID),
      c.env.KV.get(SETUP_KEYS.AIG_TOKEN),
      c.env.KV.get(SETUP_KEYS.BROWSER_RENDER_ACCOUNT_ID),
      c.env.KV.get(SETUP_KEYS.BROWSER_RENDER_TOKEN),
      c.env.KV.get(SETUP_KEYS.STRICT_EGRESS),
      c.env.KV.get(SETUP_KEYS.OPERATOR_JWT_STAMPING),
      c.env.KV.get(SETUP_KEYS.R2_SSE_DISABLED),
      c.env.KV.get(SETUP_KEYS.DOWNLOADS_DISABLED),
      c.env.KV.get(SETUP_KEYS.DYNAMIC_ROUTES),
      c.env.KV.get(SETUP_KEYS.DEFAULT_ROUTE),
      c.env.KV.get(SETUP_KEYS.ROUTE_CONTEXT_WINDOWS),
      c.env.KV.get(SETUP_KEYS.REASONING_CONFIGURATION),
      c.env.KV.get(SETUP_KEYS.GROUP_ROUTING),
      readActiveAgents(c.env.KV),
      c.env.KV.get(SETUP_KEYS.ACCESS_OPERATOR_WEBHOOK_BYPASS_STATUS),
    ]);
    const configurableAgents = CONFIGURABLE_ENTERPRISE_AGENTS.filter((agent) => installedAgents(c.env).includes(agent));
    const activeAgents = storedActiveAgents?.filter((agent) => configurableAgents.includes(agent)) ?? configurableAgents;

    sections.access = {
      adminUsers: allUsers.filter((user) => user.role === 'admin').map((user) => user.email),
      userAccessGroups: parseAccessGroups(enterpriseAccessGroup),
      adminAccessGroups: parseAccessGroups(enterpriseAdminAccessGroup),
      operatorWebhookBypassStatus: operatorWebhookBypassStatus ?? 'missing',
    };
    const rawRouteSettings = routeContextWindows === null
      ? {}
      : (() => {
          try { return JSON.parse(routeContextWindows) as unknown; }
          catch { return routeContextWindows; }
        })();
    const routeSettings = parseRouteSettings(rawRouteSettings);
    const parsedDefaultRoute = parseObject(defaultRoute);
    const parsedGroupRouting = parseObject(groupRouting) ?? {};
    const migration = reasoningConfigurationRaw ? null : migrateLegacyReasoningAssignments({
      routeSettings: rawRouteSettings,
      defaults: {
        global: parsedDefaultRoute,
        groups: parsedGroupRouting as Record<string, { defaultRoute?: unknown; reasoning?: unknown }>,
      },
    });
    const reasoningConfiguration = reasoningConfigurationRaw
      ? parseReasoningConfiguration(reasoningConfigurationRaw)
      : migration!.proposed;
    sections.aiRouting = {
      gatewayUrl: aigGatewayUrl || c.env.AIG_GATEWAY_URL || '',
      gatewayId: aigGatewayId || c.env.AIG_GATEWAY_ID || '',
      tokenState: secretState(aigToken, c.env.AIG_TOKEN),
      dynamicRoutes: parseArray(dynamicRoutes),
      nativeTargets: await readNativeTargetViews(c.env, reasoningConfiguration),
      defaultRoute: parsedDefaultRoute,
      routeContextWindows: routeSettings.contextWindows,
      routeReasoningProfiles: Object.fromEntries(Object.entries(reasoningConfiguration.routeAssignments).map(([route, assignment]) => [route, assignment.activeProfile.id])),
      reasoningConfiguration,
      fallbackRouting: reasoningConfiguration.fallbackRouting ?? { enabled: false },
      ...(migration && { reasoningMigration: { persisted: false, errors: migration.errors } }),
      availableAccessGroups: parseAccessGroups(enterpriseAccessGroup),
      groupRouting: parsedGroupRouting,
    };
    sections.codingAgents = { activeAgents, configurableAgents };
    sections.browserRendering = {
      configured: Boolean(browserAccountId && browserToken),
      ...(browserAccountId && { accountId: browserAccountId }),
      tokenState: secretState(browserToken),
    };
    let jwtStamping;
    try { jwtStamping = parseJwtStampingPolicy(jwtStampingRaw ? JSON.parse(jwtStampingRaw) : null); }
    catch { jwtStamping = { mode: 'off' as const, destinations: [] as [] }; }
    sections.securityEgress = { strictGatewayEgress: strictEgress === 'active', jwtStamping };
    sections.dataGovernance = {
      governedMode: r2SseDisabled === 'active',
      viewOnlyStorage: downloadsDisabled === 'active',
      syncPolicyMode: await readSyncPolicyMode(c.env.KV),
    };
  }

  const activeRun = parseObject(activeRunRaw);
  const latest = Object.fromEntries(latestEntries.filter((entry): entry is [ConfigurationSection, Record<string, unknown>] => entry[1] !== null));

  return c.json({
    mode,
    revision: parseRevision(revisionRaw),
    applicableSections: [...applicableSections, 'mcpPortals'],
    sections: { ...sections, mcpPortals: { portals: await getConfiguredMcpPortals(c.env.KV) } },
    activeRunId: typeof activeRun?.runId === 'string' ? activeRun.runId : null,
    latest,
  });
});

// Local instance configuration only: no setup execution, restart, or OAuth side effects.
app.get('/mcp-portals', requireAdmin, async (c) => {
  return c.json(await getConfiguredMcpPortals(c.env.KV));
});

app.put('/mcp-portals', requireAdmin, async (c) => {
  let portals;
  try { portals = validateMcpPortals(await c.req.json()); }
  catch (reason) {
    return c.json({ error: reason instanceof SyntaxError ? 'Invalid JSON.' : reason instanceof Error ? reason.message : 'Invalid portal configuration.' }, 400);
  }
  await c.env.KV.put(SETUP_KEYS.MCP_PORTALS, JSON.stringify(portals));
  return c.json(portals);
});

app.get('/branding', requireAdmin, async c => {
  c.header('Cache-Control', 'no-store');
  return c.json(await readBranding(c.env.USAGE_DB));
});

app.post('/branding/reset-tips', requireAdmin, async c => {
  if (c.req.header('Content-Type')?.split(';')[0]?.trim() !== 'application/json'
      || !tipsReset.safeParse(await c.req.json().catch(() => null)).success) {
    return c.json({ error: 'Confirm the dashboard tips reset.', code: 'VALIDATION_ERROR' }, 400);
  }
  return c.json(await resetDashboardTips(c.env.USAGE_DB));
});

app.put('/branding', requireAdmin, async c => {
  const patch = brandingPatch.safeParse(await c.req.json().catch(() => null));
  if (!patch.success || !Object.keys(patch.data).length) return c.json({ error: 'Invalid branding settings.', code: 'VALIDATION_ERROR' }, 400);
  const { icon, ...fields } = patch.data;
  const db = c.env.USAGE_DB;
  if (icon === undefined) return c.json(await patchBranding(db, fields));
  let iconVersion = '';
  if (icon) {
    const bytes = await validateBrandIcon(icon).catch(() => null);
    if (!bytes) return c.json({ error: 'Expected a static 96 × 96 PNG up to 64 KiB.', code: 'VALIDATION_ERROR' }, 400);
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(bytes)));
    iconVersion = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
  }
  return c.json(await patchBranding(db, { ...fields, iconVersion, icon: icon.slice('data:image/png;base64,'.length) }));
});

export default app;
