import { brandingIcons } from '../../routes/branding';
import { mockCloudflareOAuthAccountPolicy } from '../helpers/mock-cloudflare-oauth-account-policy';
import { brandingDb, initializeBranding } from '../helpers/branding-db';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { Env } from '../../types';
import type { AuthVariables } from '../../middleware/auth';
import { AppError } from '../../lib/error-types';
import { createMockKV } from '../helpers/mock-kv';
import { SETUP_KEYS } from '../../lib/kv-keys';
import { getBuiltInProfileRef } from '../../lib/reasoning-profiles';
import { serializeReasoningConfiguration } from '../../lib/reasoning-configuration';
import { createNativeTarget, serializeNativeAiTargets } from '../../lib/native-ai-targets';

let mockRole = 'admin';
let mockAuthReject = false;

vi.mock('../../middleware/auth', () => ({
  authMiddleware: vi.fn(async (c: any, next: any) => {
    if (mockAuthReject) throw new AppError('AUTH_ERROR', 401, 'Not authenticated');
    c.set('user', { email: 'admin@example.com', authenticated: true, role: mockRole });
    c.set('bucketName', 'codeflare-admin');
    return next();
  }),
  requireAdmin: vi.fn(async (c: any, next: any) => {
    if (c.get('user')?.role !== 'admin') return c.json({ error: 'Forbidden' }, 403);
    return next();
  }),
}));

import adminConfigurationRoutes from '../../routes/admin/configuration';

function createApp(envOverrides: Partial<Env> = {}) {
  const kv = createMockKV();
  const env = {
    KV: kv as unknown as KVNamespace,
    USAGE_DB: mockCloudflareOAuthAccountPolicy().db,
    ...envOverrides,
  } as Env;
  const app = new Hono<{ Bindings: Env; Variables: AuthVariables }>();
  app.use('*', async (c, next) => {
    c.env = env;
    return next();
  });
  app.route('/admin/configuration', adminConfigurationRoutes);
  app.onError((err, c) => {
    if (err instanceof AppError) return c.json(err.toJSON(), err.statusCode as ContentfulStatusCode);
    return c.json({ error: String(err) }, 500);
  });
  app.route('/branding', brandingIcons);
  return { app, kv };
}

const commonSections = ['access', 'domain', 'dataGovernance', 'managedEnvironment', 'github', 'cloudflareConnection', 'usageReports', 'mcpPortals'];
const enterpriseSections = [
  'access', 'domain', 'aiRouting', 'codingAgents', 'browserRendering', 'securityEgress',
  'dataGovernance', 'managedEnvironment', 'github', 'cloudflareConnection', 'usageReports', 'mcpPortals',
];

describe('GET /admin/configuration (REQ-SETUP-017)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRole = 'admin';
    mockAuthReject = false;
  });

  it('rejects unauthenticated and non-admin requests', async () => {
    const { app } = createApp();
    mockAuthReject = true;
    expect((await app.request('/admin/configuration')).status).toBe(401);

    mockAuthReject = false;
    mockRole = 'user';
    expect((await app.request('/admin/configuration')).status).toBe(403);
  });

  it.each([
    [{}, 'default'],
    [{ ONBOARDING_LANDING_PAGE: 'active' }, 'onboarding'],
    [{ SAAS_MODE: 'active' }, 'saas'],
  ] as const)('returns one non-enterprise mode contract for %s', async (overrides, expectedMode) => {
    const { app, kv } = createApp(overrides as Partial<Env>);
    await kv.put(SETUP_KEYS.CUSTOM_DOMAIN, 'admin.example.com');
    await kv.put('admin:configuration:revision', '3');

    const response = await app.request('/admin/configuration');
    expect(response.status).toBe(200);
    const body = await response.json() as any;
    expect(body.mode).toBe(expectedMode);
    expect(body.revision).toBe(3);
    expect(body.applicableSections).toEqual(commonSections);
    expect(body.sections.domain).toEqual({ customDomain: 'admin.example.com' });
    expect(body.sections.aiRouting).toBeUndefined();
    expect(body.sections.cloudflareConnection).toBeDefined();
    expect(body.sections.dataGovernance).toEqual({ syncPolicyMode: 'exclude' });

    await kv.put(SETUP_KEYS.SYNC_POLICY_MODE, 'include');
    await kv.put(SETUP_KEYS.R2_SSE_DISABLED, 'active');
    await kv.put(SETUP_KEYS.DOWNLOADS_DISABLED, 'active');
    const before = Array.from(kv._store.entries());
    const saved = await app.request('/admin/configuration');
    expect(saved.status).toBe(200);
    expect((await saved.json() as any).sections.dataGovernance).toEqual({ syncPolicyMode: 'include' });
    expect(Array.from(kv._store.entries())).toEqual(before);
  });

  it.each([
    {}, { ONBOARDING_LANDING_PAGE: 'active' }, { SAAS_MODE: 'active' }, { ENTERPRISE_MODE: 'active' },
  ])('REQ-AGENT-227 AC1: Environment projection reads empty and saved portals from the existing owner in %s', async (overrides) => {
    const { app, kv } = createApp(overrides as Partial<Env>);
    const empty = await app.request('/admin/configuration');
    expect(empty.status).toBe(200);
    expect((await empty.json() as any).sections.mcpPortals).toEqual({ portals: [] });
    const portals = [{ name: 'tools', url: 'https://portal.example.com/mcp?codemode=search_and_execute' }];
    await kv.put(SETUP_KEYS.MCP_PORTALS, JSON.stringify(portals));
    const saved = await app.request('/admin/configuration');
    expect(saved.status).toBe(200);
    const body = await saved.json() as any;
    expect(body.applicableSections).toContain('mcpPortals');
    expect(body.sections.mcpPortals).toEqual({ portals });
  });

  it('returns administrators inside the round-trippable allowed-user set', async () => {
    const { app, kv } = createApp();
    await kv.put('user:admin@example.com', JSON.stringify({ role: 'admin', accessTier: 'advanced' }));
    await kv.put('user:user@example.com', JSON.stringify({ role: 'user', accessTier: 'advanced' }));
    const body = await (await app.request('/admin/configuration')).json() as any;
    expect(body.sections.access).toEqual({
      adminUsers: ['admin@example.com'],
      allowedUsers: ['admin@example.com', 'user@example.com'],
    });
  });

  it('returns enterprise credential sources without exposing secret bytes', async () => {
    const { app, kv } = createApp({
      ENTERPRISE_MODE: 'active',
      AIG_GATEWAY_URL: 'https://gateway.ai.cloudflare.com/v1/deploy-account/deploy-gateway',
      AIG_TOKEN: 'deployment-secret-must-not-leak',
    });
    await kv.put(SETUP_KEYS.AIG_GATEWAY_URL, 'https://api.cloudflare.com/client/v4/accounts/abcdef0123456789abcdef0123456789/');
    await kv.put(SETUP_KEYS.AIG_GATEWAY_ID, 'admin-gateway');
    await kv.put(SETUP_KEYS.BROWSER_RENDER_ACCOUNT_ID, 'browser-account');
    await kv.put('admin:configuration:active-run', JSON.stringify({ runId: 'run-1' }));

    const response = await app.request('/admin/configuration');
    expect(response.status).toBe(200);
    const body = await response.json() as any;
    expect(body.mode).toBe('enterprise');
    expect(body.applicableSections).toEqual(enterpriseSections);
    expect(body.sections.aiRouting).toMatchObject({
      gatewayUrl: 'https://api.cloudflare.com/client/v4/accounts/abcdef0123456789abcdef0123456789/',
      gatewayId: 'admin-gateway',
      tokenState: 'deployment',
    });
    expect(body.sections.browserRendering).toEqual({
      configured: false,
      accountId: 'browser-account',
      tokenState: 'none',
    });
    expect(body.activeRunId).toBe('run-1');
    expect(JSON.stringify(body)).not.toContain('deployment-secret-must-not-leak');
    expect(body.sections.cloudflareConnection).toEqual({ clientId: '', clientSecretState: 'none' });
  });

  it('REQ-OPERATOR-026: surfaces the managed operator webhook bypass provisioning status in Access configuration', async () => {
    const { app, kv } = createApp({ ENTERPRISE_MODE: 'active' });
    await kv.put(SETUP_KEYS.ACCESS_OPERATOR_WEBHOOK_BYPASS_STATUS, 'error');

    const response = await app.request('/admin/configuration');

    expect(response.status).toBe(200);
    const body = await response.json() as any;
    expect(body.sections.access.operatorWebhookBypassStatus).toBe('error');
  });

  it('round-trips the canonical reasoning configuration stored by Administration', async () => {
    const { app, kv } = createApp({ ENTERPRISE_MODE: 'active' });
    const activeProfile = getBuiltInProfileRef('workers-ai-glm-thinking');
    const reasoningConfiguration = {
      schemaVersion: 1 as const,
      customProfileRevisions: [],
      routeAssignments: {
        development: {
          activeProfile,
          routeVersion: 'route-v2',
          legs: [{ nodeId: 'primary', provider: 'workers-ai', declaredModel: 'glm', profileRef: activeProfile }],
        },
      },
    };
    await kv.put(SETUP_KEYS.REASONING_CONFIGURATION, serializeReasoningConfiguration(reasoningConfiguration));
    await kv.put(SETUP_KEYS.DYNAMIC_ROUTES, JSON.stringify(['development']));
    await kv.put(SETUP_KEYS.ROUTE_CONTEXT_WINDOWS, JSON.stringify({ development: 262144 }));

    const response = await app.request('/admin/configuration');

    expect(response.status).toBe(200);
    const body = await response.json() as any;
    expect(body.sections.aiRouting.reasoningConfiguration).toEqual(reasoningConfiguration);
    expect(body.sections.aiRouting.routeReasoningProfiles).toEqual({ development: 'workers-ai-glm-thinking' });
  });

  it('reloads a persisted native target through the sanitized Administration projection', async () => {
    const { app, kv } = createApp({ ENTERPRISE_MODE: 'active' });
    const profileRef = getBuiltInProfileRef('native-openai-compat');
    await kv.put(SETUP_KEYS.NATIVE_AI_TARGETS, serializeNativeAiTargets({
      schemaVersion: 1,
      targets: [createNativeTarget({
        id: '6af8fc3b-5352-4d52-ac55-0c342673960d',
        label: 'GPT-5.6 Terra',
        model: 'gpt-5.6-terra',
        contextWindow: 200000,
        provider: 'openai',
        providerConfigId: 'private-provider-binding',
        profileRef,
        enabled: true,
      })],
    }));

    const response = await app.request('/admin/configuration');

    expect(response.status).toBe(200);
    const body = await response.json() as any;
    expect(body.sections.aiRouting.nativeTargets).toEqual([
      expect.objectContaining({
        id: '6af8fc3b-5352-4d52-ac55-0c342673960d',
        label: 'GPT-5.6 Terra',
        model: 'gpt-5.6-terra',
        provider: 'openai',
        profileRef,
      }),
    ]);
    expect(JSON.stringify(body)).not.toContain('private-provider-binding');
  });

  it('keeps a saved native target visible when the gateway no longer has its provider binding', async () => {
    const { app, kv } = createApp({ ENTERPRISE_MODE: 'active',
      AIG_GATEWAY_URL: 'https://gateway.ai.cloudflare.com/v1/0123456789abcdef0123456789abcdef/replacement',
      AIG_TOKEN: 'deployment-token',
    });
    const target = createNativeTarget({
      id: '6af8fc3b-5352-4d52-ac55-0c342673960d', label: 'Old Bedrock', model: 'eu.anthropic.claude-sonnet-5',
      contextWindow: 200000, provider: 'aws-bedrock', providerConfigId: 'private-provider-binding',
      profileRef: getBuiltInProfileRef('bedrock-anthropic-compat'), enabled: false,
    });
    const stored = serializeNativeAiTargets({ schemaVersion: 1, targets: [target] });
    await kv.put(SETUP_KEYS.NATIVE_AI_TARGETS, stored);
    const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = new URL(new Request(input, init).url);
      if (!url.pathname.endsWith('/replacement/provider_configs') && !url.pathname.endsWith('/custom-providers')) {
        throw new Error('Unexpected management request');
      }
      return Response.json({ success: true, result: [], result_info: { page: 1, count: 0, per_page: 100, total_count: 0 } });
    });
    try {
      const response = await app.request('/admin/configuration');
      expect(response.status).toBe(200);
      const body = await response.json() as any;
      expect(body.sections.aiRouting.nativeTargets).toEqual([
        expect.objectContaining({ id: target.id, provider: 'aws-bedrock', label: target.label, enabled: false }),
      ]);
      expect(JSON.stringify(body)).not.toContain('private-provider-binding');
      expect(await kv.get(SETUP_KEYS.NATIVE_AI_TARGETS)).toBe(stored);
    } finally { fetcher.mockRestore(); }
  });

  it('keeps configuration available when persisted native targets are malformed', async () => {
    const { app, kv } = createApp({
      ENTERPRISE_MODE: 'active',
      AIG_GATEWAY_URL: 'https://gateway.ai.cloudflare.com/v1/0123456789abcdef0123456789abcdef/gateway',
      AIG_TOKEN: 'deployment-token',
    });
    await kv.put(SETUP_KEYS.NATIVE_AI_TARGETS, '{not-json');
    const fetcher = vi.spyOn(globalThis, 'fetch');

    const response = await app.request('/admin/configuration');

    expect(response.status).toBe(200);
    expect((await response.json() as any).sections.aiRouting.nativeTargets).toEqual([]);
    expect(fetcher).not.toHaveBeenCalled();
    fetcher.mockRestore();
  });

  it('fails closed when persisted native-target storage cannot be read', async () => {
    const { app, kv } = createApp({ ENTERPRISE_MODE: 'active' });
    const read = kv.get.getMockImplementation()!;
    kv.get.mockImplementation(async (key, type) => {
      if (key === SETUP_KEYS.NATIVE_AI_TARGETS) throw new Error('native target storage unavailable');
      return read(key, type);
    });

    const response = await app.request('/admin/configuration');

    expect(response.status).toBe(500);
  });

  it('does not call provider management when no native targets are saved', async () => {
    const { app } = createApp({
      ENTERPRISE_MODE: 'active',
      AIG_GATEWAY_URL: 'https://gateway.ai.cloudflare.com/v1/0123456789abcdef0123456789abcdef/gateway',
      AIG_TOKEN: 'deployment-token',
    });
    const fetcher = vi.spyOn(globalThis, 'fetch');

    const response = await app.request('/admin/configuration');

    expect(response.status).toBe(200);
    expect((await response.json() as any).sections.aiRouting.nativeTargets).toEqual([]);
    expect(fetcher).not.toHaveBeenCalled();
    fetcher.mockRestore();
  });

  it('surfaces malformed legacy reasoning storage as a non-persisted migration error', async () => {
    const { app, kv } = createApp({ ENTERPRISE_MODE: 'active' });
    await kv.put(SETUP_KEYS.ROUTE_CONTEXT_WINDOWS, '{not-json');
    vi.mocked(kv.put).mockClear();

    const response = await app.request('/admin/configuration');

    expect(response.status).toBe(200);
    const body = await response.json() as any;
    expect(body.sections.aiRouting.reasoningConfiguration.routeAssignments).toEqual({});
    expect(body.sections.aiRouting.reasoningMigration).toEqual({
      persisted: false,
      errors: [expect.objectContaining({ code: 'legacy_configuration_malformed' })],
    });
    expect(kv.put).not.toHaveBeenCalled();
    expect(kv.delete).not.toHaveBeenCalled();
    expect(await kv.get(SETUP_KEYS.ROUTE_CONTEXT_WINDOWS)).toBe('{not-json');
  });

  it('prefers Administration secret state and reads direct latest summaries without listing Activity', async () => {
    const { app, kv } = createApp({ ENTERPRISE_MODE: 'active', AIG_TOKEN: 'deployment-token' });
    await kv.put(SETUP_KEYS.AIG_TOKEN, JSON.stringify({ encrypted: 'admin-token-ciphertext' }));
    await kv.put(SETUP_KEYS.BROWSER_RENDER_TOKEN, JSON.stringify({ encrypted: 'browser-token-ciphertext' }));
    await kv.put(SETUP_KEYS.BROWSER_RENDER_ACCOUNT_ID, 'browser-account');
    await kv.put('admin:configuration:latest:aiRouting', JSON.stringify({ runId: 'latest-ai', state: 'succeeded' }));

    const response = await app.request('/admin/configuration');
    expect(response.status).toBe(200);
    const body = await response.json() as any;
    expect(body.sections.aiRouting.tokenState).toBe('administration');
    expect(body.sections.browserRendering).toEqual({
      configured: true,
      accountId: 'browser-account',
      tokenState: 'administration',
    });
    expect(body.latest.aiRouting).toEqual({ runId: 'latest-ai', state: 'succeeded' });
    expect(kv.list).not.toHaveBeenCalledWith(expect.objectContaining({ prefix: 'admin:configuration:run:' }));
    expect(JSON.stringify(body)).not.toContain('ciphertext');
  });
});


describe('REQ-SETUP-032: independent deployment branding', () => {
  beforeAll(initializeBranding);
  const path = '/admin/configuration/branding';
  const save = (app: ReturnType<typeof createApp>['app'], patch: unknown) => app.request(path, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch),
  });
  beforeEach(async () => {
    mockRole = 'admin';
    mockAuthReject = false;
    await brandingDb.prepare('DELETE FROM deployment_branding').run();
  });

  it('changes the tips default independently and requires an explicit admin reset', async () => {
    const { app } = createApp({ USAGE_DB: brandingDb });
    const reset = (body: object) => app.request(path + '/reset-tips', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    expect(await (await reset({ confirm: true })).json()).toMatchObject({ tipsRevision: 1, tipsDefault: false });
    expect(await (await save(app, { tipsDefault: true, title: 'Team' })).json()).toMatchObject({ tipsDefault: true, tipsRevision: 1 });
    for (const patch of [{ tipsDefault: 'false' }, { tipsRevision: 2 }, { resetTips: true }]) {
      expect((await save(app, patch)).status).toBe(400);
    }
    expect((await reset({})).status).toBe(400);
    expect((await reset({ confirm: false })).status).toBe(400);
    expect((await reset({ confirm: true, tipsDefault: false })).status).toBe(400);
    mockRole = 'user';
    expect((await reset({ confirm: true })).status).toBe(403);
    expect((await save(app, { tipsDefault: false })).status).toBe(403);
    mockAuthReject = true;
    expect((await reset({ confirm: true })).status).toBe(401);
    mockAuthReject = false;
    mockRole = 'admin';
    expect(await (await reset({ confirm: true })).json()).toMatchObject({ tipsRevision: 2, tipsDefault: true, title: 'Team' });
    expect(await (await app.request(path)).json()).toMatchObject({ tipsRevision: 2, tipsDefault: true, title: 'Team' });
  });

  it('only accepts an explicit boolean override policy from an administrator', async () => {
    const { app } = createApp({ USAGE_DB: brandingDb });
    expect((await save(app, { allowPersonalOverrides: true })).status).toBe(200);
    for (const invalid of ['false', null, 0]) {
      expect((await save(app, { title: 'Bad', allowPersonalOverrides: invalid })).status).toBe(400);
    }
    mockRole = 'user';
    expect((await save(app, { allowPersonalOverrides: false })).status).toBe(403);
    mockRole = 'admin';
    expect(await (await app.request(path)).json()).toMatchObject({ title: '', allowPersonalOverrides: true });
  });

  it('restricts branding reads and writes to administrators', async () => {
    const { app } = createApp({ USAGE_DB: brandingDb });
    mockRole = 'user';
    expect((await app.request(path)).status).toBe(403);
    expect((await save(app, { title: 'No' })).status).toBe(403);
    expect((await save(app, { fontFamily: 'system' })).status).toBe(403);
    mockAuthReject = true;
    expect((await save(app, { title: 'No' })).status).toBe(401);
  });

  it('limits UI scale to the five admin choices and rejects invalid edits atomically', async () => {
    const { app } = createApp({ USAGE_DB: brandingDb });
    expect(await (await app.request(path)).json()).toMatchObject({ uiScale: 90 });
    for (const uiScale of [80, 90, 100, 110, 120]) {
      expect(await (await save(app, { uiScale })).json()).toMatchObject({ uiScale });
    }
    for (const uiScale of [null, 79, 95, 121, '90', '90%']) {
      expect((await save(app, { title: 'Invalid', uiScale })).status).toBe(400);
    }
    mockRole = 'user';
    expect((await save(app, { uiScale: 90 })).status).toBe(403);
    mockRole = 'admin';
    expect(await (await app.request(path)).json()).toMatchObject({ uiScale: 120, title: '' });
  });

  it('persists only supported font choices and preserves independent branding edits', async () => {
    const { app } = createApp({ USAGE_DB: brandingDb });
    for (const fontFamily of [
      'system', 'mono', 'arial', 'georgia', 'inter', 'source-sans-3', 'ibm-plex-sans', 'atkinson-hyperlegible',
      'atkinson-hyperlegible-mono', 'cascadia-code', 'cascadia-mono', 'geist-mono',
      'google-sans-code', 'inconsolata', 'intel-one-mono', 'kode-mono',
      'martian-mono', 'noto-sans-mono', 'red-hat-mono', 'roboto-mono',
      'source-code-pro', 'spline-sans-mono', 'suse-mono', 'victor-mono',
      'dm-sans', 'space-grotesk', 'fraunces', 'libre-baskerville',
      'manrope', 'nunito-sans', 'source-serif-4', 'lora', 'ibm-plex-mono', 'fira-code',
    ]) {
      expect(await (await save(app, { fontFamily })).json()).toMatchObject({ fontFamily });
    }
    await save(app, { title: 'Studio' });
    for (const patch of [{ fontFamily: 'url(https://example.com)' }, { fontFamily: null }, { fontSize: 24 }]) {
      expect((await save(app, { ...patch, title: 'Rejected' })).status).toBe(400);
    }
    expect(await (await app.request(path)).json()).toMatchObject({ title: 'Studio', fontFamily: 'fira-code' });
    await save(app, { fontFamily: '' });
    expect(await (await app.request(path)).json()).toMatchObject({ title: 'Studio', fontFamily: '' });
  });

  it('saves and clears branding independently without touching DNS', async () => {
    const { app, kv } = createApp({ USAGE_DB: brandingDb });
    await kv.put(SETUP_KEYS.CUSTOM_DOMAIN, 'admin.example.com');
    const blank = { title: '', accentColor: '', iconVersion: '', fontFamily: '', uiScale: 90, allowPersonalOverrides: false, tipsDefault: false, tipsRevision: 0 };
    expect(await (await app.request(path)).json()).toEqual(blank);
    expect((await save(app, { title: '  Studio  ' })).status).toBe(200);
    const result = await save(app, { accentColor: '#112233' });
    expect(await result.json()).toEqual({ ...blank, title: 'Studio', accentColor: '#112233' });
    for (const invalid of [{ title: 'x'.repeat(33) }, { title: 'x\ny' }, { accentColor: 'red' }, { customDomain: 'other.example' }, { icon: 'data:image/png;base64,YQ==' }]) {
      expect((await save(app, invalid)).status).toBe(400);
    }
    expect(await (await app.request(path)).json()).toEqual({ ...blank, title: 'Studio', accentColor: '#112233' });
    expect(await (await save(app, { title: ' ', accentColor: '' })).json()).toEqual(blank);
    expect(await kv.get(SETUP_KEYS.CUSTOM_DOMAIN)).toBe('admin.example.com');
  });

  const first = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAGAAAABgCAYAAADimHc4AAAAO0lEQVR4nO3BMQEAAADCoPVPbQhfoAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgNcAkGAAAR9NKNUAAAAASUVORK5CYII=';
  it('preserves both edits when title and icon removal overlap', async () => {
    const { app } = createApp({ USAGE_DB: brandingDb });
    const initial = await save(app, { title: 'Old', accentColor: '#123456', icon: first });
    const { iconVersion } = await initial.json() as { iconVersion: string };
    expect(iconVersion).toMatch(/^[a-f0-9]{64}$/);
    const edits = await Promise.all([save(app, { icon: '' }), save(app, { title: 'New' })]);
    expect(edits.map(response => response.status)).toEqual([200, 200]);
    expect(await (await app.request(path)).json()).toEqual({ title: 'New', accentColor: '#123456', iconVersion: '', fontFamily: '', uiScale: 90, allowPersonalOverrides: false, tipsDefault: false, tipsRevision: 0 });
    expect((await app.request('/branding/icon/' + iconVersion)).status).toBe(404);
  });

  it('caches only the current normalized icon under its digest', async () => {
    const { app } = createApp({ USAGE_DB: brandingDb });
    const next = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAGAAAABgCAYAAADimHc4AAAAwElEQVR4nO3RoQ0AMBDEsNt/6XaMBzEIj+S97emuXQ/UAwCgHQAA7QAAaAcAQDsAANoBANAOAIB2AAC0AwCgHQAA7QAAaAcAQDsAANoBANAOAIB2AAC0AwCgHQAA7QAAaAcAQDsAANoBANAOAIB2AAC0AwCgHQAA7QAAaAcAQDsAANoBANAOAIB2AAC0AwCgHQAA7QAAaAcAQDsAANoBANAOAIB2AAC0AwCgHQAA7QAAaAcAQDsAANoBANAOAIB2H3wevCrp+YlQAAAAAElFTkSuQmCC';
    const upload = async (icon: string) => {
      const saved = await save(app, { icon });
      expect(saved.status).toBe(200);
      return (await saved.json() as { iconVersion: string }).iconVersion;
    };
    const version = await upload(first);
    expect(version).toMatch(/^[a-f0-9]{64}$/);
    await save(app, { title: 'Team' });
    const icon = await app.request('/branding/icon/' + version);
    expect(icon.headers.get('Cache-Control')).toContain('immutable');
    expect(icon.headers.get('Content-Type')).toBe('image/png');
    expect(Buffer.from(await icon.arrayBuffer()).toString('base64')).toBe(first.split(',')[1]);
    const replacement = await upload(next);
    expect(replacement).not.toBe(version);
    expect((await app.request('/branding/icon/' + version)).status).toBe(404);
    expect(await upload('')).toBe('');
    expect((await app.request('/branding/icon/' + replacement)).status).toBe(404);
    expect(await (await app.request(path)).json()).toEqual({ title: 'Team', accentColor: '', iconVersion: '', fontFamily: '', uiScale: 90, allowPersonalOverrides: false, tipsDefault: false, tipsRevision: 0 });
  });
});
