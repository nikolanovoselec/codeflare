import { mockCloudflareOAuthAccountPolicy } from '../helpers/mock-cloudflare-oauth-account-policy';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { Env } from '../../types';
import type { AuthVariables } from '../../middleware/auth';
import { AppError } from '../../lib/error-types';
import { createMockKV } from '../helpers/mock-kv';
import { ADMIN_CONFIGURATION_KEYS, SETUP_KEYS } from '../../lib/kv-keys';
import { getBuiltInProfileRef } from '../../lib/reasoning-profiles';
import { parseReasoningConfiguration } from '../../lib/reasoning-configuration';
import { encryptAndStore, getAndDecrypt, getOrImportKey } from '../../lib/kv-crypto';
import { getCloudflareProvider } from '../../lib/cloudflare-token';
import { createNativeTarget, nativeTargetHandle } from '../../lib/native-ai-targets';
import { issueRouteCheck } from '../../lib/reasoning-verification';
import { routingGatewayUrl, routingInventoryFixtures, verifiedRoutingConfiguration } from '../helpers/verified-routing';

vi.mock('../../lib/ai-gateway-management', async (original) => ({
  ...await original<typeof import('../../lib/ai-gateway-management')>(),
  loadActiveRouteVersion: vi.fn(async (_account: string, _gateway: string, route: string) => routingInventoryFixtures.get(route)),
}));

vi.mock('@cloudflare/containers', () => ({ getContainer: vi.fn() }));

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

import configurationPreviewRoutes from '../../routes/admin/configuration-previews';
import configurationRunRoutes from '../../routes/admin/configuration-runs';
import adminConfigurationRoutes from '../../routes/admin/configuration';
import githubRoutes from '../../routes/github';

function createApp(envOverrides: Partial<Env> = {}) {
  const kv = createMockKV();
  const env = { KV: kv as unknown as KVNamespace, USAGE_DB: mockCloudflareOAuthAccountPolicy().db, ...envOverrides } as Env;
  if (env.ENTERPRISE_MODE === 'active' && env.AIG_TOKEN) kv._set(SETUP_KEYS.REASONING_CONFIGURATION, verifiedRoutingConfiguration({
    schemaVersion: 1, customProfileRevisions: [], routeAssignments: { claude: { activeProfile: getBuiltInProfileRef('workers-ai-glm-thinking') } },
  }, { gatewayUrl: routingGatewayUrl, token: env.AIG_TOKEN }));
  const app = new Hono<{ Bindings: Env; Variables: AuthVariables }>();
  app.use('*', async (c, next) => {
    c.env = env;
    return next();
  });
  app.route('/admin/configuration-previews', configurationPreviewRoutes);
  app.route('/admin/configuration-runs', configurationRunRoutes);
  app.route('/admin/configuration', adminConfigurationRoutes);
  app.route('/api/github', githubRoutes);
  app.onError((err, c) => {
    if (err instanceof AppError) return c.json(err.toJSON(), err.statusCode as ContentfulStatusCode);
    return c.json({ error: String(err) }, 500);
  });
  return { app, kv };
}

function post(app: ReturnType<typeof createApp>['app'], body: unknown): Promise<Response> {
  return Promise.resolve(app.request('/admin/configuration-previews', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }));
}

const apply = (app: ReturnType<typeof createApp>['app'], body: unknown) => app.request('/admin/configuration-runs', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});

const administrationModes = [
  ['default', {}],
  ['onboarding', { ONBOARDING_LANDING_PAGE: 'active' }],
  ['saas', { SAAS_MODE: 'active' }],
  ['enterprise', { ENTERPRISE_MODE: 'active' }],
] as const;

const enterpriseAiValues = {
  gatewayUrl: routingGatewayUrl,
  replacementToken: '',
  dynamicRoutes: ['claude'],
  defaultRoute: { route: 'claude', reasoning: 'medium' },
  routeContextWindows: { claude: 200000 },
  routeReasoningProfiles: { claude: 'workers-ai-glm-thinking' },
  groupRouting: [{ accessGroup: 'engineering', routes: ['claude'], defaultRoute: 'claude', reasoning: 'medium' }],
};

describe('POST /admin/configuration-previews (REQ-SETUP-018)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRole = 'admin';
    mockAuthReject = false;
  });

  it.each([
    ['cloudflareConnection', { clientId: 'cf-client', replacementSecret: 'test-secret' },
      ' workers-scripts:edit \r\nzone.read', 'workers-scripts.edit\nzone.read'],
    ['github', { providerType: 'oauth', appClientId: '', oauthClientId: 'gh-client', oauthReplacementSecret: 'test-secret' },
      ' public_repo \r\nuser:email', 'public_repo\nuser:email'],
  ] as const)('REQ-SETUP-030: reviews, applies and disables %s custom scopes', async (section, client, input, canonical) => {
    const { app } = createApp({ ENCRYPTION_KEY: Buffer.alloc(32, 11).toString('base64') });
    const request = { section, baseRevision: 0, values: { ...client, customScopes: input } };
    for (const customScopes of ['', 'read:user repo', 'repo\nrepo']) {
      expect((await post(app, { ...request, values: { ...client, customScopes } })).status).toBe(400);
    }
    const apply = (baseRevision: number, customScopes: string | null) => app.request('/admin/configuration-runs', { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ section, baseRevision, values: { ...client, customScopes } }) });
    mockRole = 'user';
    expect((await post(app, request)).status).toBe(403);
    expect((await apply(0, input)).status).toBe(403);
    mockRole = 'admin';
    const preview = await post(app, request);
    expect(preview.status).toBe(200);
    expect(await preview.json()).toMatchObject({ changes: expect.arrayContaining([
      expect.objectContaining({ field: 'customScopes', after: canonical }),
    ]) });
    const reload = async () => (await (await app.request('/admin/configuration')).json()) as { sections: Record<string, { customScopes?: string }> };
    expect((await reload()).sections[section].customScopes).toBeUndefined();
    for (const [revision, submitted, saved] of [[0, input, canonical], [1, null, undefined]] as const) {
      const response = await apply(revision, submitted);
      expect(response.status).toBe(200);
      const events = (await response.text()).trim().split('\n');
      expect(JSON.parse(events.at(-1)!)).toMatchObject({ run: { state: 'succeeded' } });
      const { sections } = await reload();
      expect(sections[section].customScopes).toBe(saved);
      expect(sections[section === 'github' ? 'cloudflareConnection' : 'github'].customScopes).toBeUndefined();
    }
  });

  it('REQ-SETUP-031: reviews, saves, preserves and clears normalized Cloudflare account IDs', async () => {
    const { app } = createApp({ ENCRYPTION_KEY: Buffer.alloc(32, 11).toString('base64') });
    const section = 'cloudflareConnection';
    const account = 'a'.repeat(32);
    const second = 'b'.repeat(32);
    const client = { clientId: 'cf-client', replacementSecret: 'test-secret' };
    function request(baseRevision: number, values: object) { return { section, baseRevision, values: { ...client, ...values } }; }
    function apply(baseRevision: number, values: object) {
      return app.request('/admin/configuration-runs', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(request(baseRevision, values)) });
    }
    async function read() {
      return ((await (await app.request('/admin/configuration')).json()) as { sections: { cloudflareConnection: { allowedAccountIds?: string } } })
        .sections.cloudflareConnection.allowedAccountIds;
    }
    for (const bad of ['', 'not-an-account', `${account} ${second}`]) {
      expect((await post(app, request(0, { allowedAccountIds: bad }))).status).toBe(400);
    }
    const input = ` ${account.toUpperCase()}\r\n${second}\n${account}`;
    const expected = `${account}\n${second}`;
    mockRole = 'user';
    expect((await post(app, request(0, { allowedAccountIds: input }))).status).toBe(403);
    mockRole = 'admin';
    const preview = await post(app, request(0, { allowedAccountIds: input }));
    expect(preview.status).toBe(200);
    expect(await preview.json()).toMatchObject({ changes: expect.arrayContaining([expect.objectContaining({ field: 'allowedAccountIds', after: expected })]) });
    expect(await read()).toBeUndefined();
    for (const [revision, patch, saved] of [
      [0, { allowedAccountIds: input }, expected], [1, { clientId: 'updated-cf-client' }, expected], [2, { allowedAccountIds: null }, undefined],
    ] as const) {
      const response = await apply(revision, patch);
      expect(response.status).toBe(200);
      expect(JSON.parse((await response.text()).trim().split('\n').at(-1)!)).toMatchObject({ run: { state: 'succeeded' } });
      expect(await read()).toBe(saved);
    }
  });

  it.each([
    ['cloudflareConnection', SETUP_KEYS.CLOUDFLARE_OAUTH_CLIENT_SECRET, { clientId: 'cf-client', customScopes: 'zone.read' }],
    ['github', SETUP_KEYS.GITHUB_OAUTH_CLIENT_SECRET, { providerType: 'oauth', appClientId: '', oauthClientId: 'gh-client', customScopes: 'repo' }],
  ] as const)('REQ-SETUP-030: %s rejects unreadable preserved OAuth credentials without mutation', async (section, key, values) => {
    const { app, kv } = createApp({ ENCRYPTION_KEY: Buffer.alloc(32, 11).toString('base64') });
    await kv.put(key, 'v1:invalid');
    const before = [...kv._store];
    const request = { section, baseRevision: 0, values };
    expect((await post(app, request)).status).toBe(400);
    expect((await app.request('/admin/configuration-runs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(request) })).status).toBe(400);
    expect([...kv._store]).toEqual(before);
  });

  it('REQ-SETUP-030: settings stay readable when the selected GitHub secret cannot be decrypted', async () => {
    const { app, kv } = createApp({ OAUTH_CLIENT_ID: 'deployment-client', OAUTH_CLIENT_SECRET: 'test-secret' });
    const encryptionEnv = { KV: kv, ENCRYPTION_KEY: Buffer.alloc(32, 11).toString('base64') } as unknown as Env;
    await kv.put(SETUP_KEYS.GITHUB_PROVIDER_TYPE, 'app');
    await kv.put(SETUP_KEYS.GITHUB_APP_CLIENT_ID, 'saved-app');
    await encryptAndStore(encryptionEnv.KV, SETUP_KEYS.GITHUB_APP_CLIENT_SECRET, { secret: 'saved-secret' }, await getOrImportKey(encryptionEnv));
    await kv.put(SETUP_KEYS.GITHUB_OAUTH_CUSTOM_SCOPES, 'repo');
    const ciphertext = await kv.get(SETUP_KEYS.GITHUB_APP_CLIENT_SECRET);
    const read = kv.get.getMockImplementation()!;
    kv.get.mockImplementation(async (key, type) => {
      if (key === SETUP_KEYS.GITHUB_APP_CLIENT_SECRET && type === 'json') return JSON.parse(ciphertext as string);
      return read(key, type);
    });
    const before = [...kv._store];
    const response = await app.request('/admin/configuration');
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ sections: { github: { providerType: 'app', customScopes: 'repo', customScopesActive: null } } });
    expect([...kv._store]).toEqual(before);
  });

  it.each(['/admin/configuration', '/api/github/connect'])('REQ-SEC-006: GitHub Setup secret remains unchanged after %s', async (path) => {
    const { app, kv } = createApp({ ENCRYPTION_KEY: Buffer.alloc(32, 11).toString('base64') });
    await kv.put(SETUP_KEYS.GITHUB_PROVIDER_TYPE, 'oauth');
    await kv.put(SETUP_KEYS.GITHUB_OAUTH_CLIENT_ID, 'saved-client');
    const secretKey = SETUP_KEYS.GITHUB_OAUTH_CLIENT_SECRET;
    const legacyRecord = JSON.stringify({ secret: 'synthetic-legacy-secret' });
    await kv.put(secretKey, legacyRecord);
    await kv.put(SETUP_KEYS.GITHUB_OAUTH_CUSTOM_SCOPES, 'repo');
    // Use an immediate synthetic encryption result so any queued write completes
    // before the next event-loop turn. The assertion is on the persisted value.
    const encrypt = vi.spyOn(crypto.subtle, 'encrypt').mockResolvedValue(new ArrayBuffer(16));
    try {
      const response = await app.request(path);
      if (path === '/admin/configuration') {
        expect(response.status).toBe(200);
        const body = await response.text();
        expect(JSON.parse(body)).toMatchObject({ sections: { github: { customScopes: 'repo', customScopesActive: true } } });
        expect(body).not.toContain('synthetic-legacy-secret');
      } else {
        expect(response.status).toBe(302);
        expect(new URL(response.headers.get('location')!).searchParams.get('client_id')).toBe('saved-client');
      }
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      expect(await kv.get(secretKey)).toBe(legacyRecord);
    } finally {
      encrypt.mockRestore();
    }
  });

  it('REQ-SETUP-030: edits and resets active GitHub fallback scopes without blocking provider settings', async () => {
    const { app, kv } = createApp({ OAUTH_CLIENT_ID: 'deployment-client', OAUTH_CLIENT_SECRET: 'test-secret', OAUTH_JWT_SECRET: 'state-secret' });
    await kv.put(SETUP_KEYS.GITHUB_PROVIDER_TYPE, 'oauth');
    await kv.put(SETUP_KEYS.GITHUB_OAUTH_CLIENT_ID, 'incomplete-client');
    const draft = { section: 'github', values: { providerType: 'oauth', appClientId: '', oauthClientId: 'incomplete-client', customScopes: 'public_repo' } };
    const apply = async (baseRevision: number, values: Record<string, unknown>) => {
      const request = { section: draft.section, baseRevision, values };
      expect((await post(app, request)).status).toBe(200);
      const response = await app.request('/admin/configuration-runs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(request) });
      expect(response.status).toBe(200);
      expect(JSON.parse((await response.text()).trim().split('\n').at(-1)!)).toMatchObject({ run: { state: 'succeeded' } });
    };
    const authorize = async () => {
      const response = await app.request('/api/github/connect?tier=minimal');
      expect(response.status).toBe(302);
      const query = new URL(response.headers.get('location')!).searchParams;
      expect(query.get('client_id')).toBe('deployment-client');
      return query.get('scope');
    };
    await apply(0, draft.values);
    expect(await authorize()).toBe('public_repo');
    const incompleteApp = { providerType: 'app', appClientId: '', oauthClientId: 'incomplete-client' };
    await apply(1, incompleteApp);
    await apply(2, { ...incompleteApp, signInUrl: 'https://github.com/example-org' });
    const settings = await (await app.request('/admin/configuration')).json();
    expect(settings).toMatchObject({ sections: { github: { providerType: 'app', customScopes: 'public_repo', customScopesActive: true, signInUrl: 'https://github.com/example-org' } } });
    expect(await authorize()).toBe('public_repo');
    await apply(3, { ...incompleteApp, customScopes: null });
    expect((await authorize())?.split(' ')).toContain('gist');
  });

  it.each(administrationModes)('REQ-SETUP-017/018/024: %s Integrations previews, directly applies and reloads encrypted OAuth registration with blank-secret preservation', async (_mode, overrides) => {
    const encryptionKey = Buffer.alloc(32, 11).toString('base64');
    const { app, kv } = createApp({ ...overrides, ENCRYPTION_KEY: encryptionKey });
    const env = { ...overrides, KV: kv as unknown as KVNamespace, ENCRYPTION_KEY: encryptionKey } as Env;
    const key = await getOrImportKey(env);
    await encryptAndStore(env.KV, SETUP_KEYS.BROWSER_RENDER_TOKEN, { token: 'distinct-admin-browser-secret' }, key);
    await kv.put(SETUP_KEYS.BROWSER_RENDER_ACCOUNT_ID, 'admin-browser-account');
    await encryptAndStore(env.KV, 'deploy-keys:owner', { cloudflareApiToken: 'distinct-owner-grant', cloudflareTokenSource: 'oauth' }, key);
    const browser = await kv.get(SETUP_KEYS.BROWSER_RENDER_TOKEN);
    const grant = await kv.get('deploy-keys:owner');
    const initial = await app.request('/admin/configuration');
    expect(initial.status).toBe(200);
    const initialBody = await initial.json() as any;
    expect(initialBody.applicableSections).toContain('cloudflareConnection');
    expect(initialBody.sections.cloudflareConnection).toEqual({ clientId: '', clientSecretState: 'none' });
    const secret = 'synthetic-oauth-client-secret';
    for (const [baseRevision, replacementSecret] of [secret, '', ''].entries()) {
      // Changing and explicitly clearing the identifier do not clear the saved secret.
      const clientId = baseRevision === 2 ? '' : `client-${baseRevision}`;
      const request = { section: 'cloudflareConnection', baseRevision, values: { clientId, replacementSecret } };
      const before = Array.from(kv._store.entries());
      const preview = await post(app, request);
      expect(preview.status).toBe(200);
      const previewText = await preview.text();
      const plan = JSON.parse(previewText);
      expect(plan).toMatchObject({ section: 'cloudflareConnection', baseRevision, currentRevision: baseRevision,
        tasks: [{ id: 'configure_cloudflare_connection', dependsOn: [] }] });
      expect(plan.changes).toContainEqual({ field: 'replacementSecret', secret: { willReplace: baseRevision === 0 } });
      expect(previewText).not.toContain(secret);
      expect(Array.from(kv._store.entries())).toEqual(before);
      const priorSecret = await kv.get(SETUP_KEYS.CLOUDFLARE_OAUTH_CLIENT_SECRET);
      // Apply is stateless: no preview receipt or replacement secret is required on subsequent saves.
      const applied = await app.request('/admin/configuration-runs', { method: 'POST',
        headers: { 'content-type': 'application/json' }, body: JSON.stringify(request) });
      expect(applied.status).toBe(200);
      expect(applied.headers.get('content-type')).toContain('application/x-ndjson');
      const stream = await applied.text();
      const events = stream.trim().split('\n').map(line => JSON.parse(line));
      const terminal = events.at(-1).run;
      expect(terminal).toMatchObject({ section: 'cloudflareConnection', state: 'succeeded',
        resultingRevision: baseRevision + 1, tasks: [{ id: 'configure_cloudflare_connection', state: 'succeeded' }] });
      expect(await kv.get(ADMIN_CONFIGURATION_KEYS.REVISION)).toBe(String(baseRevision + 1));
      expect(await kv.get(ADMIN_CONFIGURATION_KEYS.ACTIVE_RUN)).toBeNull();
      expect(await kv.get(SETUP_KEYS.CLOUDFLARE_OAUTH_CLIENT_ID)).toBe(clientId || null);
      const ciphertext = await kv.get(SETUP_KEYS.CLOUDFLARE_OAUTH_CLIENT_SECRET) as string;
      expect(ciphertext.startsWith('v1:')).toBe(true);
      expect(ciphertext).not.toContain(secret);
      if (baseRevision > 0) expect(ciphertext).toBe(priorSecret);
      expect(await getAndDecrypt(env.KV, SETUP_KEYS.CLOUDFLARE_OAUTH_CLIENT_SECRET, key)).toEqual({ secret });
      const reloaded = await app.request('/admin/configuration');
      expect(reloaded.status).toBe(200);
      const reloadText = await reloaded.text();
      expect(JSON.parse(reloadText)).toMatchObject({ revision: baseRevision + 1,
        sections: { cloudflareConnection: { clientId, clientSecretState: 'administration' } } });
      const persisted = await kv.get(`${ADMIN_CONFIGURATION_KEYS.RUN_PREFIX}${terminal.runId}`) as string;
      const reconnect = await app.request(`/admin/configuration-runs/${encodeURIComponent(terminal.runId)}`);
      expect(reconnect.status).toBe(200);
      const reconnectText = await reconnect.text();
      expect(JSON.parse(reconnectText)).toEqual(terminal);
      const latest = await kv.get(`${ADMIN_CONFIGURATION_KEYS.LATEST_PREFIX}cloudflareConnection`) as string;
      expect(JSON.parse(latest)).toMatchObject({ runId: terminal.runId, state: 'succeeded' });
      for (const output of [previewText, stream, reloadText, persisted, reconnectText, latest]) {
        for (const marker of [secret, 'distinct-admin-browser-secret', 'distinct-owner-grant', ciphertext]) expect(output).not.toContain(marker);
      }
      const provider = await getCloudflareProvider(env);
      if (clientId) {
        expect(provider?.source).toBe('oauth');
        expect(new URL(provider!.authorizeUrl({ state: 's', redirectUri: 'https://app/cb', scope: 'offline_access' })).searchParams.get('client_id')).toBe(clientId);
      } else expect(provider).toBeNull();
      expect(await kv.get(SETUP_KEYS.BROWSER_RENDER_TOKEN)).toBe(browser);
      expect(await kv.get('deploy-keys:owner')).toBe(grant);
    }
  });

  describe('REQ-SUB-027: company rate in usageReports', () => {
    const schedule = { enabled: true, recipients: ['ops@example.com'], day: 1, hour: 9, timezone: 'UTC' };
    const rate = { amount: '1.80', unit: 'hour', currency: 'CHF' };

    it.each([
      { ...schedule, rate }, { enabled: false, rate },
      { ...schedule, rate: { ...rate, amount: '0', unit: 'second' } },
      { enabled: false, rate: { ...rate, amount: '999999999999.123456789012', unit: 'minute' } },
      schedule, { enabled: false },
    ])('previews without writes and reloads the exact revisioned settings %j', async values => {
      const { app, kv } = createApp();
      const body = { section: 'usageReports', baseRevision: 0, values };
      const preview = await post(app, body);
      expect(preview.status).toBe(200);
      if ('rate' in values) expect(await preview.json()).toMatchObject({
        changes: expect.arrayContaining([expect.objectContaining({ field: 'rate', after: values.rate })]),
      });
      expect([...kv._store]).toEqual([]);
      const saved = await apply(app, body);
      expect(saved.status).toBe(200);
      const { run } = JSON.parse((await saved.text()).trim().split('\n').at(-1)!);
      expect(run.state).toBe('succeeded');
      const current = await (await app.request('/admin/configuration')).json() as { revision: number; sections: { usageReports: unknown } };
      expect(current.revision).toBe(1);
      expect(current.sections.usageReports).toEqual({ ...values, settingsRevision: 1, ...('rate' in values && { exportRevision: run.runId }) });
      expect(kv._store.has('admin:usage-reports:next:1')).toBe(values.enabled);
    });

    it('advances the public report revision on rate changes without exposing internal schedule ownership', async () => {
      const { app } = createApp();
      for (const [baseRevision, values] of [schedule, { ...schedule, rate }, schedule].entries()) {
        const response = await apply(app, { section: 'usageReports', baseRevision, values });
        expect(response.status).toBe(200);
        const { run } = JSON.parse((await response.text()).trim().split('\n').at(-1)!);
        const current = await (await app.request('/admin/configuration')).json() as { sections: { usageReports: unknown } };
        expect(current.sections.usageReports).toEqual({ ...values, settingsRevision: baseRevision + 1, ...('rate' in values && { exportRevision: run.runId }) });
      }
    });

    it.each([schedule, { enabled: false }])('rejects invalid rates in preview and direct Apply without mutation: %j', async settings => {
      const { app, kv } = createApp();
      for (const invalid of [
        ...[1.8, '', '-1', '1e2', '1.2.3', '1000000000000', '0.0000000000001'].map(amount => ({ ...rate, amount })),
        { ...rate, unit: 'day' }, { ...rate, currency: 'CH, F' }, { amount: '1', unit: 'hour' }, { ...rate, extra: true },
      ]) {
        const body = { section: 'usageReports', baseRevision: 0, values: { ...settings, rate: invalid } };
        for (const send of [post, apply]) {
          const response = await send(app, body);
          expect(response.status, JSON.stringify(invalid)).toBe(400);
          expect(await response.json()).toMatchObject({ code: 'validation_error' });
        }
      }
      expect([...kv._store]).toEqual([]);
    });
  });

  describe.each(administrationModes)('REQ-SETUP-018: %s Integrations boundary', (_mode, overrides) => {
    const values = { clientId: 'new-client', replacementSecret: 'submitted-secret-must-not-leak' };

    it.each(['unauthenticated', 'non-admin', 'stale'] as const)('rejects %s on read/preview/direct Apply without mutation', async guard => {
      const { app, kv } = createApp({ ...overrides, ENCRYPTION_KEY: Buffer.alloc(32, 12).toString('base64') });
      await kv.put(SETUP_KEYS.CLOUDFLARE_OAUTH_CLIENT_ID, 'saved-client');
      await kv.put(SETUP_KEYS.CLOUDFLARE_OAUTH_CLIENT_SECRET, 'saved-secret-bytes');
      if (guard === 'stale') await kv.put(ADMIN_CONFIGURATION_KEYS.REVISION, '2');
      if (guard === 'unauthenticated') mockAuthReject = true;
      if (guard === 'non-admin') mockRole = 'user';
      const before = Array.from(kv._store.entries());
      const body = { section: 'cloudflareConnection', baseRevision: 0, values };
      if (guard !== 'stale') expect((await app.request('/admin/configuration')).status).toBe(guard === 'unauthenticated' ? 401 : 403);
      for (const response of [await post(app, body), await apply(app, body)]) {
        expect(response.status).toBe(guard === 'stale' ? 409 : guard === 'unauthenticated' ? 401 : 403);
        const text = await response.text();
        if (guard === 'stale') expect(JSON.parse(text)).toMatchObject({ code: 'configuration_revision_conflict', currentRevision: 2 });
        expect(text).not.toContain(values.replacementSecret);
      }
      expect(Array.from(kv._store.entries())).toEqual(before);
    });

    it.each(['missing-encryption', 'forged-browser-token'] as const)('rejects %s in preview and direct Apply without writes', async invalid => {
      const { app, kv } = createApp(invalid === 'missing-encryption' ? overrides
        : { ...overrides, ENCRYPTION_KEY: Buffer.alloc(32, 12).toString('base64') });
      const before = Array.from(kv._store.entries());
      const body = { section: 'cloudflareConnection', baseRevision: 0,
        values: { ...values, ...(invalid === 'forged-browser-token' ? { replacementToken: 'forged-browser-secret', accountId: 'forged-account' } : {}) } };
      for (const response of [await post(app, body), await apply(app, body)]) {
        expect(response.status).toBe(400);
        const text = await response.text();
        expect(JSON.parse(text)).toMatchObject({ code: 'validation_error' });
        expect(text).not.toContain(values.replacementSecret);
        expect(text).not.toContain('forged-browser-secret');
      }
      expect(Array.from(kv._store.entries())).toEqual(before);
    });

    it.each(['run', 'setup'] as const)('rejects direct Apply under the %s admission guard without changing credentials', async guard => {
      const { app, kv } = createApp(overrides);
      await kv.put(SETUP_KEYS.CLOUDFLARE_OAUTH_CLIENT_ID, 'saved-client');
      await kv.put(SETUP_KEYS.CLOUDFLARE_OAUTH_CLIENT_SECRET, 'saved-secret-bytes');
      if (guard === 'run') await kv.put(ADMIN_CONFIGURATION_KEYS.ACTIVE_RUN, JSON.stringify({
        runId: 'active-integrations', updatedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
      }));
      else await kv.put(SETUP_KEYS.CONFIGURING, String(Date.now()));
      const before = Array.from(kv._store.entries());
      const response = await apply(app, { section: 'cloudflareConnection', baseRevision: 0,
        values: { clientId: 'new-client', replacementSecret: '' } });
      expect(response.status).toBe(409);
      expect(response.headers.get('content-type')).toContain('application/json');
      expect(await response.json()).toMatchObject({ code: guard === 'run' ? 'configuration_run_active' : 'setup_configuration_active' });
      expect(Array.from(kv._store.entries())).toEqual(before);
    });
  });

  it.each(administrationModes)('REQ-SETUP-017/018/028: %s sync policy defaults, previews without writes, applies both directions, and preserves omission', async (mode, overrides) => {
    const { app, kv } = createApp(overrides);
    await kv.put(SETUP_KEYS.R2_SSE_DISABLED, mode === 'saas' ? 'inactive' : 'active');
    await kv.put(SETUP_KEYS.DOWNLOADS_DISABLED, mode === 'enterprise' || mode === 'onboarding' ? 'inactive' : 'active');
    await kv.put(SETUP_KEYS.MANAGED_ENVIRONMENT_CONFIG, '{ "enabled": false, "retained": "managed bytes" }');
    await kv.put('unrelated:sentinel', 'unchanged bytes');
    const initial = await app.request('/admin/configuration');
    expect(initial.status).toBe(200);
    const initialBody = await initial.json() as any;
    expect(initialBody.mode).toBe(mode);
    expect(initialBody.applicableSections).toContain('dataGovernance');
    expect(initialBody.sections.dataGovernance).toEqual(mode === 'enterprise'
      ? { governedMode: true, viewOnlyStorage: false, syncPolicyMode: 'exclude' }
      : { syncPolicyMode: 'exclude' });
    const selections = ['include', undefined, 'exclude'] as const;
    for (const [baseRevision, selection] of selections.entries()) {
      const expected = selection ?? 'include';
      const values = {
        ...(mode === 'enterprise' && { governedMode: false, viewOnlyStorage: baseRevision === 1 }),
        ...(selection !== undefined && { syncPolicyMode: selection }),
      };
      const before = Array.from(kv._store.entries());
      const preview = await post(app, { section: 'dataGovernance', baseRevision, values });
      expect(preview.status).toBe(200);
      const plan = await preview.json() as { changes: Array<{ field: string; after: unknown }>; tasks: Array<{ id: string; dependsOn: string[] }> };
      expect(plan.changes.filter(change => change.field === 'syncPolicyMode')).toEqual(
        selection === undefined ? [] : [expect.objectContaining({ field: 'syncPolicyMode', after: expected })]);
      // Task IDs and dependencies are the public bounded execution-plan contract.
      expect(plan.tasks).toEqual(mode === 'enterprise' ? [
        { id: 'configure_r2_sse', dependsOn: [] },
        { id: 'configure_downloads_disabled', dependsOn: [] },
        { id: 'configure_sync_policy', dependsOn: [] },
      ] : [{ id: 'configure_sync_policy', dependsOn: [] }]);
      if (mode !== 'enterprise') expect(plan.changes.every(change => change.field === 'syncPolicyMode')).toBe(true);
      expect(Array.from(kv._store.entries())).toEqual(before);
      const applied = await app.request('/admin/configuration-runs', { method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ section: 'dataGovernance', baseRevision, values }) });
      expect(applied.status).toBe(200);
      expect(applied.headers.get('content-type')).toContain('application/x-ndjson');
      const events = (await applied.text()).trim().split('\n').map(line => JSON.parse(line));
      expect(events.at(-1).run).toMatchObject({ state: 'succeeded', resultingRevision: baseRevision + 1 });
      expect(events.at(-1).run.tasks).toEqual(plan.tasks.map(task => expect.objectContaining({ id: task.id, state: 'succeeded' })));
      expect(await kv.get(SETUP_KEYS.SYNC_POLICY_MODE)).toBe(expected);
      expect(await kv.get(ADMIN_CONFIGURATION_KEYS.REVISION)).toBe(String(baseRevision + 1));
      expect(await kv.get(ADMIN_CONFIGURATION_KEYS.ACTIVE_RUN)).toBeNull();
      const reloaded = await app.request('/admin/configuration');
      expect(reloaded.status).toBe(200);
      expect((await reloaded.json() as any).sections.dataGovernance).toEqual(mode === 'enterprise'
        ? { syncPolicyMode: expected, governedMode: false, viewOnlyStorage: baseRevision === 1 }
        : { syncPolicyMode: expected });
      if (mode !== 'enterprise') {
        const settings = (entries: Array<[string, string]>) => entries.filter(([key]) =>
          key !== SETUP_KEYS.SYNC_POLICY_MODE && key !== ADMIN_CONFIGURATION_KEYS.REVISION
          && key !== ADMIN_CONFIGURATION_KEYS.ACTIVE_RUN && !key.startsWith(ADMIN_CONFIGURATION_KEYS.RUN_PREFIX)
          && key !== `${ADMIN_CONFIGURATION_KEYS.LATEST_PREFIX}dataGovernance`);
        expect(settings(Array.from(kv._store.entries()))).toEqual(settings(before));
      }
    }
  });

  describe.each(administrationModes)('REQ-SETUP-028: %s policy boundary', (mode, overrides) => {
    it.each(['Include', '', true, null, 'all'])('rejects unknown submitted sync policy %s before mutation', async syncPolicyMode => {
      const { app, kv } = createApp(overrides);
      await kv.put(SETUP_KEYS.SYNC_POLICY_MODE, 'include');
      const values = { ...(mode === 'enterprise' && { governedMode: true, viewOnlyStorage: true }), syncPolicyMode };
      const valid = await post(app, { section: 'dataGovernance', baseRevision: 0, values: { ...values, syncPolicyMode: 'exclude' } });
      expect(valid.status).toBe(200);
      const before = Array.from(kv._store.entries());
      const body = { section: 'dataGovernance', baseRevision: 0, values };
      const preview = await post(app, body);
      expect(preview.status).toBe(400);
      expect(await preview.json()).toMatchObject({ code: 'validation_error' });
      const applied = await app.request('/admin/configuration-runs', { method: 'POST',
        headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      expect(applied.status).toBe(400);
      expect(await applied.json()).toMatchObject({ code: 'validation_error' });
      expect(Array.from(kv._store.entries())).toEqual(before);
    });

    it('rejects malformed stored sync policy on GET and omitted preview/direct Apply without selecting Exclude', async () => {
      const { app, kv } = createApp(overrides);
      await kv.put(SETUP_KEYS.SYNC_POLICY_MODE, 'Include');
      const before = Array.from(kv._store.entries());
      expect((await app.request('/admin/configuration')).status).toBe(500);
      const body = { section: 'dataGovernance', baseRevision: 0,
        values: mode === 'enterprise' ? { governedMode: false, viewOnlyStorage: false } : {} };
      const preview = await post(app, body);
      expect(preview.status).toBe(400);
      expect(await preview.json()).toMatchObject({ code: 'validation_error' });
      const applied = await app.request('/admin/configuration-runs', { method: 'POST',
        headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      expect(applied.status).toBe(400);
      expect(await applied.json()).toMatchObject({ code: 'validation_error' });
      expect(Array.from(kv._store.entries())).toEqual(before);
    });
  });

  it.each(administrationModes)('REQ-SETUP-018: %s sync preview rejects stale review without writes', async (mode, overrides) => {
    const { app, kv } = createApp(overrides);
    await kv.put(SETUP_KEYS.SYNC_POLICY_MODE, 'include');
    await kv.put(ADMIN_CONFIGURATION_KEYS.REVISION, '2');
    const values = { ...(mode === 'enterprise' && { governedMode: false, viewOnlyStorage: false }), syncPolicyMode: 'exclude' };
    expect((await post(app, { section: 'dataGovernance', baseRevision: 2, values })).status).toBe(200);
    const before = Array.from(kv._store.entries());
    const rejected = await post(app, { section: 'dataGovernance', baseRevision: 1, values });
    expect(rejected.status).toBe(409);
    expect(await rejected.json()).toMatchObject({ code: 'configuration_revision_conflict', currentRevision: 2 });
    expect(Array.from(kv._store.entries())).toEqual(before);
  });

  describe.each(administrationModes.slice(0, 3))('REQ-SETUP-018: %s sync-only admission', (_mode, overrides) => {
    it.each([
      { governedMode: true }, { governedMode: false },
      { viewOnlyStorage: true }, { viewOnlyStorage: false },
      { r2SseDisabled: false }, { downloadsDisabled: false },
      { immutableResources: false }, { managedResourcePolicy: 'mutable' },
      { 'setup:r2_sse_disabled': 'inactive' }, { unexpected: true },
    ])('rejects forged governance fields %j in preview AND direct Apply', async forged => {
      const { app, kv } = createApp(overrides);
      await kv.put(SETUP_KEYS.R2_SSE_DISABLED, 'active');
      await kv.put(SETUP_KEYS.DOWNLOADS_DISABLED, 'active');
      await kv.put(SETUP_KEYS.MANAGED_ENVIRONMENT_CONFIG, '{ "enabled": false, "retained": true }');
      const valid = { section: 'dataGovernance', baseRevision: 0, values: { syncPolicyMode: 'include' } };
      expect((await post(app, valid)).status).toBe(200);
      const before = Array.from(kv._store.entries());
      const body = { ...valid, values: { ...valid.values, ...forged } };
      const preview = await post(app, body);
      expect(preview.status).toBe(400);
      expect(await preview.json()).toMatchObject({ code: 'validation_error' });
      const applied = await app.request('/admin/configuration-runs', { method: 'POST',
        headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      expect(applied.status).toBe(400);
      expect(await applied.json()).toMatchObject({ code: 'validation_error' });
      expect(Array.from(kv._store.entries())).toEqual(before);
    });
  });

  it('REQ-ENTERPRISE-088 AC1: checkbox-only group grants and revocations survive preview save and reload', async () => {
    const { app, kv } = createApp({ ENTERPRISE_MODE: 'active', AIG_TOKEN: 'saved-token', AIG_GATEWAY_URL: routingGatewayUrl });
    const base = { ...enterpriseAiValues, dynamicRoutes: [], defaultRoute: { route: '', reasoning: 'off' },
      routeContextWindows: {}, reasoningConfiguration: { schemaVersion: 1, customProfileRevisions: [], routeAssignments: {} },
      fallbackRouting: { enabled: false }, groupRouting: [{ accessGroup: 'engineering', routes: [], defaultRoute: '', reasoning: 'off' }] };
    kv._set(SETUP_KEYS.GROUP_ROUTING, { engineering: { routes: [], defaultRoute: '', reasoning: 'off' } });
    kv._set(SETUP_KEYS.REASONING_CONFIGURATION, base.reasoningConfiguration);
    for (const [index, enabled] of [true, false].entries()) {
      const values = { ...base, groupRouting: [{ ...base.groupRouting[0], allowPersonalPiProviders: enabled }] };
      const response = await post(app, { section: 'aiRouting', baseRevision: index, values });
      expect(response.status).toBe(200);
      const preview = await response.json() as { changes: { field: string }[]; warnings: { code: string }[] };
      expect(preview.changes.some(change => change.field === 'groupRouting')).toBe(true);
      const saved = await app.request('/admin/configuration-runs', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ section: 'aiRouting', baseRevision: index, values, confirmedWarnings: preview.warnings.map(item => item.code) }) });
      expect(saved.status).toBe(200);
      const events = (await saved.text()).trim().split('\n').map(line => JSON.parse(line));
      expect(events.at(-1).run.state).toBe('succeeded');
      const reloaded = await app.request('/admin/configuration');
      expect(await reloaded.json()).toMatchObject({ sections: { aiRouting: { groupRouting: { engineering: { allowPersonalPiProviders: enabled } } } } });
    }
  });

  it('REQ-ENTERPRISE-088: native default survives preview save and reload without replacing managed defaults', async () => {
    const { app } = createApp({ ENTERPRISE_MODE: 'active', AIG_TOKEN: 'saved-token', AIG_GATEWAY_URL: routingGatewayUrl });
    const values = { ...enterpriseAiValues, groupRouting: [{ ...enterpriseAiValues.groupRouting[0],
      allowPersonalPiProviders: true, piDefaultSource: 'pi-native' }] };
    const response = await post(app, { section: 'aiRouting', baseRevision: 0, values });
    expect(response.status).toBe(200);
    const preview = await response.json() as { warnings: { code: string }[] };
    const saved = await app.request('/admin/configuration-runs', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ section: 'aiRouting', baseRevision: 0, values,
        confirmedWarnings: preview.warnings.map(item => item.code) }) });
    expect(saved.status).toBe(200);
    const events = (await saved.text()).trim().split('\n').map(line => JSON.parse(line));
    expect(events.at(-1).run.state).toBe('succeeded');
    const reloaded = await app.request('/admin/configuration');
    expect(await reloaded.json()).toMatchObject({ sections: { aiRouting: { groupRouting: { engineering: {
      piDefaultSource: 'pi-native', allowPersonalPiProviders: true, defaultRoute: 'claude', reasoning: 'medium',
    } } } } });
  });

  it('rejects unauthenticated and non-admin requests', async () => {
    const { app } = createApp();
    mockAuthReject = true;
    expect((await post(app, { section: 'domain', baseRevision: 0, values: { customDomain: 'admin.example.com' } })).status).toBe(401);

    mockAuthReject = false;
    mockRole = 'user';
    expect((await post(app, { section: 'domain', baseRevision: 0, values: { customDomain: 'admin.example.com' } })).status).toBe(403);
  });

  it('returns typed conflicts before validation work and persists nothing', async () => {
    const { app, kv } = createApp();
    await kv.put(ADMIN_CONFIGURATION_KEYS.REVISION, '8');
    vi.mocked(kv.put).mockClear();

    const response = await post(app, {
      section: 'domain',
      baseRevision: 7,
      values: { customDomain: 'admin.example.com' },
    });

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code: 'configuration_revision_conflict',
      currentRevision: 8,
    });
    expect(kv.put).not.toHaveBeenCalled();
    expect(kv.delete).not.toHaveBeenCalled();
  });

  it('rejects unknown, inapplicable, and incomplete section aggregates before writes', async () => {
    const { app, kv } = createApp();

    expect((await post(app, { section: 'unknown', baseRevision: 0, values: {} })).status).toBe(400);
    expect((await post(app, { section: 'aiRouting', baseRevision: 0, values: enterpriseAiValues })).status).toBe(400);
    expect((await post(app, { section: 'access', baseRevision: 0, values: { adminUsers: ['not-an-email'] } })).status).toBe(400);
    expect(kv.put).not.toHaveBeenCalled();
    expect(kv.delete).not.toHaveBeenCalled();
  });

  it('accepts an AI Gateway connection before routes or access policies exist', async () => {
    const { app, kv } = createApp({ ENTERPRISE_MODE: 'active', AIG_TOKEN: 'saved-token' });

    const response = await post(app, {
      section: 'aiRouting',
      baseRevision: 0,
      values: {
        gatewayUrl: routingGatewayUrl,
        replacementToken: '',
        dynamicRoutes: [],
        defaultRoute: { route: '', reasoning: 'off' },
        routeContextWindows: {},
        reasoningConfiguration: { schemaVersion: 1, customProfileRevisions: [], routeAssignments: {} },
        fallbackRouting: { enabled: false },
        groupRouting: [],
      },
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      section: 'aiRouting',
      tasks: [
        { id: 'configure_ai_gateway' },
        { id: 'configure_model_routing' },
      ],
    });
    expect(kv.put).not.toHaveBeenCalled();
    expect(kv.delete).not.toHaveBeenCalled();
  });

  it('REQ-ENTERPRISE-043/069: previews, saves, and reloads an inactive administrator-confirmed Dynamic Bedrock assignment and changed context', async () => {
    const token = 'deployment-token';
    const { app, kv } = createApp({ ENTERPRISE_MODE: 'active', AIG_GATEWAY_URL: routingGatewayUrl, AIG_TOKEN: token });
    const activeProfile = getBuiltInProfileRef('dynamic-bedrock-anthropic-provider-default');
    const current = parseReasoningConfiguration({
      schemaVersion: 1, customProfileRevisions: [], routeAssignments: {}, fallbackRouting: { enabled: false },
    });
    kv._set(SETUP_KEYS.REASONING_CONFIGURATION, current);
    kv._set(SETUP_KEYS.DYNAMIC_ROUTES, []);
    kv._set(SETUP_KEYS.DEFAULT_ROUTE, { route: '', reasoning: 'off' });
    kv._set(SETUP_KEYS.ROUTE_CONTEXT_WINDOWS, { bedrock_opus: 200000 });

    // Seed server-owned authority bound to the exact profile, connection, and Bedrock inventory.
    const checked = verifiedRoutingConfiguration({
      schemaVersion: 1,
      customProfileRevisions: [],
      routeAssignments: {
        bedrock_opus: {
          activeProfile,
          routeVersion: 'bedrock-opus-v1',
          legs: [{ nodeId: 'primary', provider: 'aws-bedrock', declaredModel: 'eu.anthropic.claude-opus-5', profileRef: activeProfile }],
        },
      },
    }, { gatewayUrl: routingGatewayUrl, token });
    const { verification: checkedVerification, ...assignment } = checked.routeAssignments.bedrock_opus;
    const verification = { ...checkedVerification!, method: 'administrator' as const };
    const checkId = await issueRouteCheck(kv as unknown as KVNamespace, 'bedrock_opus', verification);
    const expectedConfiguration = parseReasoningConfiguration({
      ...checked, routeAssignments: { bedrock_opus: { ...assignment, verification } },
    });
    const values = {
      gatewayUrl: routingGatewayUrl,
      replacementToken: '',
      dynamicRoutes: [],
      defaultRoute: { route: '', reasoning: 'off' },
      routeContextWindows: { bedrock_opus: 400000 },
      // The submitted document has no verification: only the server receipt grants authority.
      reasoningConfiguration: { ...checked, routeAssignments: { bedrock_opus: assignment } },
      routeChecks: { bedrock_opus: checkId },
      fallbackRouting: { enabled: false },
      groupRouting: [],
    };
    vi.mocked(kv.put).mockClear();

    const response = await post(app, { section: 'aiRouting', baseRevision: 0, values });

    expect(response.status).toBe(200);
    const preview = await response.json() as any;
    expect(preview.changes).toEqual(expect.arrayContaining([
      { field: 'reasoningConfiguration', before: current, after: expectedConfiguration },
      { field: 'routeContextWindows', before: { bedrock_opus: 200000 }, after: { bedrock_opus: 400000 } },
    ]));
    expect(kv.put).not.toHaveBeenCalled();
    expect(kv.delete).not.toHaveBeenCalled();

    const saved = await app.request('/admin/configuration-runs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        section: 'aiRouting', baseRevision: 0, values,
        confirmedWarnings: preview.warnings.map((warning: { code: string }) => warning.code),
      }),
    });
    expect(saved.status).toBe(200);
    expect(saved.headers.get('content-type')).toContain('application/x-ndjson');
    // Consuming the stream lets the real task executor finish without an ExecutionContext.
    const events = (await saved.text()).trim().split('\n').map((line) => JSON.parse(line));
    expect(events.at(-1).run).toMatchObject({
      state: 'succeeded', resultingRevision: 1,
      tasks: [
        { id: 'configure_ai_gateway', state: 'succeeded' },
        { id: 'configure_model_routing', state: 'succeeded' },
      ],
    });
    const persistedConfiguration = parseReasoningConfiguration(await kv.get(SETUP_KEYS.REASONING_CONFIGURATION));
    expect(persistedConfiguration).toEqual(expectedConfiguration);
    expect(persistedConfiguration.routeAssignments.bedrock_opus.verification).toMatchObject({
      method: 'administrator', profileRef: activeProfile, supportedLevels: [],
    });
    expect(await kv.get(SETUP_KEYS.ROUTE_CONTEXT_WINDOWS, 'json')).toEqual({ bedrock_opus: 400000 });
    expect(await kv.get(SETUP_KEYS.DYNAMIC_ROUTES, 'json')).toEqual([]);
    expect(await kv.get(SETUP_KEYS.GROUP_ROUTING)).toBeNull();

    const reloaded = await app.request('/admin/configuration');
    expect(reloaded.status).toBe(200);
    expect(await reloaded.json()).toMatchObject({
      revision: 1,
      sections: {
        aiRouting: {
          dynamicRoutes: [], groupRouting: {}, fallbackRouting: { enabled: false },
          defaultRoute: { route: '', reasoning: 'off' },
          routeContextWindows: { bedrock_opus: 400000 },
          reasoningConfiguration: expectedConfiguration,
          routeReasoningProfiles: { bedrock_opus: activeProfile.id },
        },
      },
    });

    vi.mocked(kv.put).mockClear();
    vi.mocked(kv.delete).mockClear();
    const unchanged = await post(app, { section: 'aiRouting', baseRevision: 1, values });
    expect(unchanged.status).toBe(200);
    const unchangedPreview = await unchanged.json() as any;
    // An unchanged submission must be a complete no-op, not merely unchanged selected fields.
    expect(unchangedPreview.changes).toEqual([]);
    expect(kv.put).not.toHaveBeenCalled();
    expect(kv.delete).not.toHaveBeenCalled();
    const noOpSave = await app.request('/admin/configuration-runs', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ section: 'aiRouting', baseRevision: 1, values, confirmedWarnings: [] }),
    });
    expect(noOpSave.status).toBe(409);
    expect(await noOpSave.json()).toMatchObject({ code: 'configuration_no_changes' });
    expect(kv.put).not.toHaveBeenCalled();
    expect(kv.delete).not.toHaveBeenCalled();
  });

  it('REQ-ENTERPRISE-318: confirms last Native target removal when provider inventory is unavailable', async () => {
    const { app, kv } = createApp({ ENTERPRISE_MODE: 'active', AIG_GATEWAY_URL: routingGatewayUrl, AIG_TOKEN: 'saved-token' });
    const id = '11111111-1111-4111-8111-111111111111';
    const target = createNativeTarget({ id, label: 'Old Bedrock', provider: 'aws-bedrock', providerConfigId: 'old-binding',
      model: 'eu.anthropic.claude-sonnet-5', contextWindow: 200000, profileRef: getBuiltInProfileRef('bedrock-anthropic-compat'), enabled: false });
    const document = { schemaVersion: 1, targets: [target] };
    kv._set(SETUP_KEYS.NATIVE_AI_TARGETS, document);
    const handle = nativeTargetHandle(id);
    kv._set(SETUP_KEYS.GROUP_ROUTING, { developers: { routes: [handle], defaultRoute: handle, reasoning: 'off' } });
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 503 }));
    try {
      const values = {
        gatewayUrl: routingGatewayUrl, replacementToken: '', dynamicRoutes: [], defaultRoute: { route: '', reasoning: 'off' },
        routeContextWindows: {}, reasoningConfiguration: parseReasoningConfiguration(await kv.get(SETUP_KEYS.REASONING_CONFIGURATION)),
        nativeTargets: [], fallbackRouting: { enabled: false },
        groupRouting: [{ accessGroup: 'developers', routes: [], defaultRoute: '', reasoning: 'off' }],
      };
      const envelope = { section: 'aiRouting', baseRevision: 0 };
      const preview = await post(app, { ...envelope, values });
      expect(preview.status).toBe(200);
      const review = await preview.json() as { warnings: { code: string }[]; changes: unknown[] };
      expect(review.changes).toContainEqual({ field: 'nativeTargets', before: [expect.objectContaining({ id, label: 'Old Bedrock' })], after: [] });
      expect(JSON.stringify(review)).not.toContain('old-binding');
      expect(fetcher).not.toHaveBeenCalled();
      const saved = await app.request('/admin/configuration-runs', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...envelope, values, confirmedWarnings: review.warnings.map(({ code }) => code) }) });
      expect(saved.status).toBe(200);
      const events = (await saved.text()).trim().split('\n').map((line) => JSON.parse(line));
      expect(fetcher).not.toHaveBeenCalled();
      expect(events.at(-1).run).toMatchObject({ state: 'succeeded', resultingRevision: 1 });
      expect(await kv.get(SETUP_KEYS.NATIVE_AI_TARGETS, 'json')).toEqual({ schemaVersion: 1, targets: [] });
      expect(await kv.get(SETUP_KEYS.GROUP_ROUTING, 'json')).toMatchObject({ developers: { routes: [], defaultRoute: '', reasoning: 'off' } });
    } finally { fetcher.mockRestore(); }
  });

  it('REQ-ENTERPRISE-069: compares stored policy objects with submitted ordered policies without inventing changes', async () => {
    const { app, kv } = createApp({ ENTERPRISE_MODE: 'active', AIG_GATEWAY_URL: routingGatewayUrl, AIG_TOKEN: 'saved-token' });
    const reasoningConfiguration = { schemaVersion: 1, customProfileRevisions: [], routeAssignments: {}, fallbackRouting: { enabled: false } };
    const emptyPolicy = { routes: [], defaultRoute: '', reasoning: 'off' };
    kv._set(SETUP_KEYS.REASONING_CONFIGURATION, reasoningConfiguration);
    kv._set(SETUP_KEYS.DYNAMIC_ROUTES, []);
    kv._set(SETUP_KEYS.DEFAULT_ROUTE, { route: '', reasoning: 'off' });
    kv._set(SETUP_KEYS.GROUP_ROUTING, { first: emptyPolicy, second: emptyPolicy });
    const values = {
      gatewayUrl: routingGatewayUrl, replacementToken: '', dynamicRoutes: [],
      defaultRoute: { route: '', reasoning: 'off' }, routeContextWindows: {}, reasoningConfiguration,
      fallbackRouting: { enabled: false }, routeChecks: {}, nativeTargets: [], nativeChecks: {},
      groupRouting: [{ accessGroup: 'first', ...emptyPolicy }, { accessGroup: 'second', ...emptyPolicy }],
    };
    const unchanged = await post(app, { section: 'aiRouting', baseRevision: 0, values });
    expect(unchanged.status).toBe(200);
    expect((await unchanged.json() as any).changes).toEqual([]);
    const reordered = await post(app, { section: 'aiRouting', baseRevision: 0, values: { ...values, groupRouting: [...values.groupRouting].reverse() } });
    expect(reordered.status).toBe(200);
    expect((await reordered.json() as any).changes).toEqual([{ field: 'groupRouting', before: values.groupRouting, after: [...values.groupRouting].reverse() }]);
  });

  it('REQ-ENTERPRISE-039: rejects reasoning without a global default route', async () => {
    const { app, kv } = createApp({ ENTERPRISE_MODE: 'active', AIG_TOKEN: 'saved-token' });

    const response = await post(app, {
      section: 'aiRouting',
      baseRevision: 0,
      values: {
        gatewayUrl: routingGatewayUrl,
        replacementToken: '',
        dynamicRoutes: [],
        defaultRoute: { route: '', reasoning: 'high' },
        routeContextWindows: {},
        reasoningConfiguration: { schemaVersion: 1, customProfileRevisions: [], routeAssignments: {} },
        fallbackRouting: { enabled: false },
        groupRouting: [],
      },
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: 'validation_error' });
    expect(kv.put).not.toHaveBeenCalled();
    expect(kv.delete).not.toHaveBeenCalled();
  });

  it('normalizes an Access aggregate and expands only Access work', async () => {
    const { app, kv } = createApp();

    const response = await post(app, {
      section: 'access',
      baseRevision: 0,
      values: {
        adminUsers: [' Admin@Example.com ', 'admin@example.com'],
        allowedUsers: ['USER@example.com', 'admin@example.com'],
      },
    });

    expect(response.status).toBe(200);
    const body = await response.json() as any;
    expect(body).toMatchObject({
      section: 'access',
      baseRevision: 0,
      currentRevision: 0,
      tasks: [
        { id: 'store_access_users', dependsOn: [] },
        { id: 'create_access_app', dependsOn: ['store_access_users'] },
      ],
    });
    expect(body.changes).toEqual(expect.arrayContaining([
      expect.objectContaining({ field: 'adminUsers', after: ['admin@example.com'] }),
      expect.objectContaining({ field: 'allowedUsers', after: ['admin@example.com', 'user@example.com'] }),
    ]));
    expect(body.exclusions).toEqual(expect.arrayContaining(['derive_r2_credentials', 'set_secrets', 'finalize']));
    expect(kv.put).not.toHaveBeenCalled();
    expect(kv.delete).not.toHaveBeenCalled();
  });

  it('expands Enterprise Access work and rejects removal of a routing owner', async () => {
    const { app, kv } = createApp({ ENTERPRISE_MODE: 'active' });
    await kv.put(SETUP_KEYS.GROUP_ROUTING, JSON.stringify({
      engineering: { routes: ['claude'], defaultRoute: 'claude', reasoning: 'medium' },
    }));
    vi.mocked(kv.put).mockClear();

    const invalid = await post(app, {
      section: 'access',
      baseRevision: 0,
      values: {
        adminUsers: ['admin@example.com'],
        userAccessGroups: [],
        adminAccessGroups: ['administrators'],
      },
    });
    expect(invalid.status).toBe(400);
    expect(kv.put).not.toHaveBeenCalled();

    const accepted = await post(app, {
      section: 'access',
      baseRevision: 0,
      values: {
        adminUsers: ['admin@example.com'],
        userAccessGroups: ['engineering'],
        adminAccessGroups: ['administrators'],
      },
    });
    expect(accepted.status).toBe(200);
    expect((await accepted.json() as any).tasks).toEqual([
      { id: 'store_access_users', dependsOn: [] },
      { id: 'configure_access_groups', dependsOn: ['store_access_users'] },
      { id: 'create_access_app', dependsOn: ['configure_access_groups'] },
    ]);
    expect(kv.put).not.toHaveBeenCalled();
  });

  it('REQ-ENTERPRISE-031: requires one supported reasoning profile for every route', async () => {
    const { app, kv } = createApp({ ENTERPRISE_MODE: 'active', AIG_TOKEN: 'deployment-token' });

    const missing = await post(app, {
      section: 'aiRouting',
      baseRevision: 0,
      values: { ...enterpriseAiValues, routeReasoningProfiles: {} },
    });
    expect(missing.status).toBe(400);

    const unknown = await post(app, {
      section: 'aiRouting',
      baseRevision: 0,
      values: { ...enterpriseAiValues, routeReasoningProfiles: { claude: 'arbitrary-transform' } },
    });
    expect(unknown.status).toBe(400);

    const unresolvedGptOss = await post(app, {
      section: 'aiRouting',
      baseRevision: 0,
      values: { ...enterpriseAiValues, routeReasoningProfiles: { claude: 'workers-ai-gpt-oss' } },
    });
    expect(unresolvedGptOss.status).toBe(400);

    const missingContext = await post(app, {
      section: 'aiRouting',
      baseRevision: 0,
      values: { ...enterpriseAiValues, routeContextWindows: {} },
    });
    expect(missingContext.status).toBe(400);

    for (const contextWindow of [0, -1]) {
      const nonPositive = await post(app, {
        section: 'aiRouting',
        baseRevision: 0,
        values: { ...enterpriseAiValues, routeContextWindows: { claude: contextWindow } },
      });
      expect(nonPositive.status).toBe(400);
    }
    expect(kv.put).not.toHaveBeenCalledWith(SETUP_KEYS.ROUTE_CONTEXT_WINDOWS, expect.anything());
  });

  it('REQ-ENTERPRISE-043: rejects an unchecked assignment at Save preview despite an exact enabled profile', async () => {
    const { app, kv } = createApp({ ENTERPRISE_MODE: 'active', AIG_TOKEN: 'deployment-token' });
    const values = {
      ...enterpriseAiValues,
      routeReasoningProfiles: undefined,
      reasoningConfiguration: {
        schemaVersion: 1,
        customProfileRevisions: [],
        routeAssignments: {
          claude: {
            activeProfile: getBuiltInProfileRef('workers-ai-gemma-thinking'),
            routeVersion: 'route-v1',
            legs: [{
              nodeId: 'primary', provider: 'custom-enterprise', declaredModel: 'claude-alias',
              customProviderBackend: 'administrator-owned-model',
              profileRef: getBuiltInProfileRef('workers-ai-gemma-thinking'),
            }],
          },
        },
      },
    };
    const response = await post(app, { section: 'aiRouting', baseRevision: 0, values });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: 'validation_error' });
    expect(kv.put).not.toHaveBeenCalledWith('setup:reasoning_configuration', expect.anything());
  });

  it('resolves AI Gateway URL and token independently across Administration and deployment sources', async () => {
    const administrationUrl = createApp({ ENTERPRISE_MODE: 'active', AIG_TOKEN: 'deployment-token' });
    await administrationUrl.kv.put(SETUP_KEYS.AIG_GATEWAY_URL, enterpriseAiValues.gatewayUrl);
    vi.mocked(administrationUrl.kv.put).mockClear();
    expect((await post(administrationUrl.app, {
      section: 'aiRouting', baseRevision: 0, values: enterpriseAiValues,
    })).status).toBe(200);

    const administrationToken = createApp({
      ENTERPRISE_MODE: 'active',
      AIG_GATEWAY_URL: enterpriseAiValues.gatewayUrl,
    });
    await administrationToken.kv.put(SETUP_KEYS.AIG_TOKEN, JSON.stringify({ token: 'administration-token' }));
    administrationToken.kv._set(SETUP_KEYS.REASONING_CONFIGURATION, verifiedRoutingConfiguration({
      schemaVersion: 1, customProfileRevisions: [], routeAssignments: { claude: { activeProfile: getBuiltInProfileRef('workers-ai-glm-thinking') } },
    }, { gatewayUrl: routingGatewayUrl, token: 'administration-token' }));
    vi.mocked(administrationToken.kv.put).mockClear();
    expect((await post(administrationToken.app, {
      section: 'aiRouting', baseRevision: 0, values: enterpriseAiValues,
    })).status).toBe(200);
    expect(administrationToken.kv.put).not.toHaveBeenCalled();
  });

  it('preserves an effective AI token, redacts secret values, and requires effective credentials', async () => {
    const { app, kv } = createApp({ ENTERPRISE_MODE: 'active', AIG_TOKEN: 'deployment-token-must-not-leak' });

    const accepted = await post(app, { section: 'aiRouting', baseRevision: 0, values: enterpriseAiValues });
    expect(accepted.status).toBe(200);
    const acceptedText = await accepted.text();
    expect(acceptedText).not.toContain('deployment-token-must-not-leak');
    expect(JSON.parse(acceptedText).changes).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ field: 'replacementToken' }),
    ]));
    expect(kv.put).not.toHaveBeenCalled();

    const missing = createApp({ ENTERPRISE_MODE: 'active' });
    const rejected = await post(missing.app, { section: 'aiRouting', baseRevision: 0, values: enterpriseAiValues });
    expect(rejected.status).toBe(400);
    expect(JSON.stringify(await rejected.json())).not.toContain('replacementToken');
    expect(missing.kv.put).not.toHaveBeenCalled();
  });

  it('rejects unsafe strict-egress transitions before writes', async () => {
    const { app, kv } = createApp({ ENTERPRISE_MODE: 'active' });
    const response = await post(app, {
      section: 'securityEgress', baseRevision: 0, values: {
        strictGatewayEgress: true, jwtStamping: { mode: 'off', destinations: [] },
      },
    });
    expect(response.status).toBe(400);
    expect(kv.put).not.toHaveBeenCalled();
  });

  it('previews, applies and reloads automatic JWT stamping without mutating during preview', async () => {
    const { app, kv } = createApp({ ENTERPRISE_MODE: 'active' });
    const values = { strictGatewayEgress: false,
      jwtStamping: { mode: 'list', destinations: ['api.example.test', '*.services.example.test'] } };
    const previewResponse = await post(app, { section: 'securityEgress', baseRevision: 0, values });
    expect(previewResponse.status).toBe(200);
    const preview = await previewResponse.json() as { warnings: { code: string }[] };
    expect(await kv.get(SETUP_KEYS.OPERATOR_JWT_STAMPING)).toBeNull();
    const saved = await app.request('/admin/configuration-runs', { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ section: 'securityEgress',
        baseRevision: 0, values, confirmedWarnings: preview.warnings.map(item => item.code) }) });
    expect(saved.status).toBe(200);
    await saved.text();
    expect(await kv.get(SETUP_KEYS.OPERATOR_JWT_STAMPING, 'json')).toEqual(values.jwtStamping);
    const reloaded = await app.request('/admin/configuration');
    expect(await reloaded.json()).toMatchObject({ sections: { securityEgress: values } });
  });

  it('rejects unsafe stamping destinations and requires the All disclosure warning confirmation', async () => {
    const invalid = createApp({ ENTERPRISE_MODE: 'active' });
    expect((await post(invalid.app, { section: 'securityEgress', baseRevision: 0, values: {
      strictGatewayEgress: false, jwtStamping: { mode: 'list', destinations: ['https://bad.example.test'] },
    } })).status).toBe(400);
    const all = createApp({ ENTERPRISE_MODE: 'active' });
    const response = await post(all.app, { section: 'securityEgress', baseRevision: 0, values: {
      strictGatewayEgress: false, jwtStamping: { mode: 'all', destinations: [] },
    } });
    expect(response.status).toBe(200);
    expect((await response.json() as { warnings: { code: string }[] }).warnings)
      .toEqual(expect.arrayContaining([expect.objectContaining({ code: 'jwt_stamping_all_disclosure' })]));
    const unconfirmed = await all.app.request('/admin/configuration-runs', {
      method: 'POST', headers: { 'content-type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      body: JSON.stringify({ section: 'securityEgress', baseRevision: 0, values: {
        strictGatewayEgress: false, jwtStamping: { mode: 'all', destinations: [] },
      } }),
    });
    expect(unconfirmed.status).toBe(400);
    expect(await unconfirmed.json()).toMatchObject({ code: 'configuration_warning_confirmation_required',
      warnings: [expect.objectContaining({ code: 'jwt_stamping_all_disclosure' })] });
    expect(await all.kv.get(SETUP_KEYS.OPERATOR_JWT_STAMPING)).toBeNull();
  });

  it('keeps Browser Run optional but rejects incomplete effective pairs', async () => {
    const empty = createApp({ ENTERPRISE_MODE: 'active' });
    expect((await post(empty.app, {
      section: 'browserRendering', baseRevision: 0, values: { accountId: '', replacementToken: '' },
    })).status).toBe(200);

    const incomplete = createApp({ ENTERPRISE_MODE: 'active' });
    expect((await post(incomplete.app, {
      section: 'browserRendering', baseRevision: 0, values: { accountId: 'account-1', replacementToken: '' },
    })).status).toBe(400);

    const saved = createApp({ ENTERPRISE_MODE: 'active' });
    await saved.kv.put(SETUP_KEYS.BROWSER_RENDER_TOKEN, JSON.stringify({ encrypted: 'saved-secret' }));
    vi.mocked(saved.kv.put).mockClear();
    const accepted = await post(saved.app, {
      section: 'browserRendering', baseRevision: 0, values: { accountId: 'account-1', replacementToken: '' },
    });
    expect(accepted.status).toBe(200);
    const text = await accepted.text();
    expect(text).not.toContain('saved-secret');
    expect(JSON.parse(text).changes).toEqual(expect.arrayContaining([
      { field: 'replacementToken', secret: { willReplace: false } },
    ]));
    expect(saved.kv.put).not.toHaveBeenCalled();
  });
});
