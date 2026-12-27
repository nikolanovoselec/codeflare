import { mockCloudflareOAuthAccountPolicy } from '../helpers/mock-cloudflare-oauth-account-policy';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { Env } from '../../types';
import type { AuthVariables } from '../../middleware/auth';
import { AppError } from '../../lib/error-types';
import { createMockKV } from '../helpers/mock-kv';
import { ADMIN_CONFIGURATION_KEYS, SETUP_KEYS } from '../../lib/kv-keys';
import { getBuiltInProfileRef, normalizeCustomProfile } from '../../lib/reasoning-profiles';
import { routingGatewayUrl, routingInventoryFixtures, verifiedRoutingConfiguration } from '../helpers/verified-routing';
import { issueRouteCheck } from '../../lib/reasoning-verification';
import { getOrImportKey } from '../../lib/kv-crypto';
import { getEnterpriseBrowserCreds } from '../../lib/browser-render-token';

vi.mock('../../lib/ai-gateway-management', async (original) => ({
  ...await original<typeof import('../../lib/ai-gateway-management')>(),
  loadActiveRouteVersion: vi.fn(async (_account: string, _gateway: string, route: string) => routingInventoryFixtures.get(route)),
}));

let mockRole = 'admin';
let mockAuthReject = false;

const setupOperations = vi.hoisted(() => ({
  createAccessApp: vi.fn(async () => {}),
  configureCustomDomain: vi.fn(async () => {}),
}));

vi.mock('../../routes/setup/access', () => ({
  handleCreateAccessApp: setupOperations.createAccessApp,
}));

vi.mock('../../routes/setup/custom-domain', () => ({
  handleConfigureCustomDomain: setupOperations.configureCustomDomain,
}));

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

import configurationRunRoutes from '../../routes/admin/configuration-runs';
import adminConfigurationRoutes from '../../routes/admin/configuration';
import userProfileRoutes from '../../routes/user-profile';

function createApp(envOverrides: Partial<Env> = {}) {
  const kv = createMockKV();
  const env = { KV: kv as unknown as KVNamespace, USAGE_DB: mockCloudflareOAuthAccountPolicy().db, ...envOverrides } as Env;
  const app = new Hono<{ Bindings: Env; Variables: AuthVariables }>();
  app.use('*', async (c, next) => {
    c.env = env;
    return next();
  });
  app.route('/admin/configuration-runs', configurationRunRoutes);
  app.route('/admin/configuration', adminConfigurationRoutes);
  app.onError((err, c) => {
    if (err instanceof AppError) return c.json(err.toJSON(), err.statusCode as ContentfulStatusCode);
    return c.json({ error: String(err) }, 500);
  });
  return { app, kv, env };
}

type TestApp = ReturnType<typeof createApp>['app'];

const githubValues = {
  providerType: 'app',
  appClientId: 'github-client-id',
  appReplacementSecret: '',
  oauthClientId: '',
  oauthReplacementSecret: '',
};

function post(app: TestApp, body: unknown): Promise<Response> {
  return Promise.resolve(app.request('/admin/configuration-runs', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }));
}

function snapshots(text: string): any[] {
  return text.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

describe('configuration runs (REQ-SETUP-018)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRole = 'admin';
    mockAuthReject = false;
  });

  it('rejects unauthenticated and non-admin requests', async () => {
    const { app } = createApp();
    mockAuthReject = true;
    expect((await post(app, { section: 'github', baseRevision: 0, values: githubValues })).status).toBe(401);
    mockAuthReject = false;
    mockRole = 'user';
    expect((await post(app, { section: 'github', baseRevision: 0, values: githubValues })).status).toBe(403);
  });

  it('returns typed conflicts before streaming for Setup, active runs, and stale revisions', async () => {
    const setup = createApp();
    await setup.kv.put(SETUP_KEYS.CONFIGURING, String(Date.now()));
    const setupResponse = await post(setup.app, { section: 'github', baseRevision: 0, values: githubValues });
    expect(setupResponse.status).toBe(409);
    expect(await setupResponse.json()).toMatchObject({ code: 'setup_configuration_active' });

    const active = createApp();
    await active.kv.put(ADMIN_CONFIGURATION_KEYS.ACTIVE_RUN, JSON.stringify({
      runId: 'active-run', updatedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
    }));
    const activeResponse = await post(active.app, { section: 'github', baseRevision: 0, values: githubValues });
    expect(activeResponse.status).toBe(409);
    expect(await activeResponse.json()).toMatchObject({ code: 'configuration_run_active', activeRunId: 'active-run' });

    const staleRevision = createApp();
    await staleRevision.kv.put(ADMIN_CONFIGURATION_KEYS.REVISION, '2');
    await staleRevision.kv.put(SETUP_KEYS.GITHUB_APP_CLIENT_ID, 'saved-client-id');
    const before = Array.from(staleRevision.kv._store.entries());
    const revisionResponse = await post(staleRevision.app, { section: 'github', baseRevision: 1, values: githubValues });
    expect(revisionResponse.status).toBe(409);
    expect(revisionResponse.headers.get('content-type')).toContain('application/json');
    expect(await revisionResponse.json()).toMatchObject({ code: 'configuration_revision_conflict', currentRevision: 2 });
    expect(Array.from(staleRevision.kv._store.entries())).toEqual(before);
  });

  describe.each([
    ['default', {}], ['onboarding', { ONBOARDING_LANDING_PAGE: 'active' }],
    ['saas', { SAAS_MODE: 'active' }], ['enterprise', { ENTERPRISE_MODE: 'active' }],
  ] as const)('REQ-SETUP-018: %s sync Apply admission', (mode, overrides) => {
    it.each(['revision', 'run', 'setup'] as const)('preserves stored bytes when %s guard rejects before streaming', async guard => {
      const { app, kv } = createApp(overrides);
      await kv.put(SETUP_KEYS.SYNC_POLICY_MODE, 'include');
      await kv.put(SETUP_KEYS.R2_SSE_DISABLED, 'active');
      await kv.put(SETUP_KEYS.DOWNLOADS_DISABLED, 'active');
      const current = await app.request('/admin/configuration');
      expect(current.status).toBe(200);
      expect((await current.json() as any).applicableSections).toContain('dataGovernance');
      if (guard === 'revision') await kv.put(ADMIN_CONFIGURATION_KEYS.REVISION, '2');
      if (guard === 'run') await kv.put(ADMIN_CONFIGURATION_KEYS.ACTIVE_RUN, JSON.stringify({
        runId: 'active-sync', updatedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
      }));
      if (guard === 'setup') await kv.put(SETUP_KEYS.CONFIGURING, String(Date.now()));
      const before = Array.from(kv._store.entries());
      const response = await post(app, { section: 'dataGovernance', baseRevision: 0, values: {
        ...(mode === 'enterprise' && { governedMode: false, viewOnlyStorage: false }), syncPolicyMode: 'exclude',
      } });
      expect(response.status).toBe(409);
      expect(response.headers.get('content-type')).toContain('application/json');
      expect(await response.json()).toMatchObject({ code: guard === 'revision' ? 'configuration_revision_conflict'
        : guard === 'run' ? 'configuration_run_active' : 'setup_configuration_active' });
      expect(Array.from(kv._store.entries())).toEqual(before);
    });
  });

  it('saves the corporate GitHub sign-in URL, preserves it on omission, and clears it when blank', async () => {
    const { app } = createApp();
    const endpoint = '/admin/configuration';
    const url = 'https://github.com/example-org';
    for (const [baseRevision, signInUrl, expected] of [[0, url, url], [1, undefined, url], [2, '', '']] as const) {
      const response = await post(app, { section: 'github', baseRevision, values: { ...githubValues, signInUrl } });
      expect(response.status).toBe(200);
      expect(snapshots(await response.text()).at(-1).run.state).toBe('succeeded');
      const saved = await app.request(endpoint);
      expect(saved.status).toBe(200);
      expect(await saved.json()).toMatchObject({ sections: { github: { signInUrl: expected } } });
    }
  });

  it.each(['http://github.com/example', 'https://github.com@evil.example/org', 'https://github.com/login?return_to=elsewhere', 'https://github.com/example?', 'https://github.com/example#'])('rejects unsafe GitHub sign-in URL %s', async (signInUrl) => {
    const { app } = createApp();
    const response = await post(app, { section: 'github', baseRevision: 0, values: { ...githubValues, signInUrl } });
    expect(response.status).toBe(400);
  });

  it('streams sanitized snapshots, applies one section, increments revision once, and releases admission', async () => {
    const { app, kv } = createApp({ ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64') });
    const secretMarker = 'must-never-enter-run-record';

    const response = await post(app, {
      section: 'github',
      baseRevision: 0,
      values: { ...githubValues, appReplacementSecret: secretMarker },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('application/x-ndjson');
    const text = await response.text();
    const events = snapshots(text);
    expect(events.length).toBeGreaterThanOrEqual(4);
    expect(events.every((event) => event.type === 'snapshot')).toBe(true);
    expect(events[0].run.state).toBe('queued');
    expect(events.at(-1).run).toMatchObject({
      version: 1,
      section: 'github',
      baseRevision: 0,
      resultingRevision: 1,
      initiatedBy: 'admin@example.com',
      state: 'succeeded',
      tasks: [{ id: 'configure_github', state: 'succeeded' }],
    });
    expect(text).not.toContain(secretMarker);
    expect(await kv.get(SETUP_KEYS.GITHUB_PROVIDER_TYPE)).toBe('app');
    expect(await kv.get(SETUP_KEYS.GITHUB_APP_CLIENT_ID)).toBe('github-client-id');
    expect(await kv.get(ADMIN_CONFIGURATION_KEYS.REVISION)).toBe('1');
    expect(await kv.get(ADMIN_CONFIGURATION_KEYS.ACTIVE_RUN)).toBeNull();

    const runId = events[0].run.runId as string;
    expect(kv.put).toHaveBeenCalledWith(
      `${ADMIN_CONFIGURATION_KEYS.RUN_PREFIX}${runId}`,
      expect.any(String),
      expect.objectContaining({ expirationTtl: 90 * 24 * 60 * 60 }),
    );
    expect(kv.put).toHaveBeenCalledWith(
      ADMIN_CONFIGURATION_KEYS.ACTIVE_RUN,
      expect.any(String),
      expect.objectContaining({ expirationTtl: 15 * 60 }),
    );
    const persisted = await kv.get(`${ADMIN_CONFIGURATION_KEYS.RUN_PREFIX}${runId}`) as string;
    expect(persisted).not.toContain(secretMarker);
    expect(JSON.parse(persisted)).toEqual(events.at(-1).run);
    expect(JSON.parse(await kv.get(`admin:configuration:latest:github`) as string)).toMatchObject({ runId, state: 'succeeded' });
  });

  it.each([
    {}, { ONBOARDING_LANDING_PAGE: 'active' }, { SAAS_MODE: 'active' }, { ENTERPRISE_MODE: 'active' },
  ])('REQ-SETUP-024: removes explicitly cleared non-secret OAuth client IDs in %j', async overrides => {
    const { app, kv } = createApp(overrides);
    await kv.put(SETUP_KEYS.GITHUB_APP_CLIENT_ID, 'saved-github-app');
    await kv.put(SETUP_KEYS.GITHUB_OAUTH_CLIENT_ID, 'saved-github-oauth');
    await kv.put(SETUP_KEYS.CLOUDFLARE_OAUTH_CLIENT_ID, 'saved-cloudflare-oauth');

    const githubResponse = await post(app, {
      section: 'github',
      baseRevision: 0,
      values: {
        providerType: 'app',
        appClientId: '',
        appReplacementSecret: '',
        oauthClientId: '',
        oauthReplacementSecret: '',
      },
    });
    expect(snapshots(await githubResponse.text()).at(-1).run.state).toBe('succeeded');
    expect(await kv.get(SETUP_KEYS.GITHUB_APP_CLIENT_ID)).toBeNull();
    expect(await kv.get(SETUP_KEYS.GITHUB_OAUTH_CLIENT_ID)).toBeNull();

    const cloudflareResponse = await post(app, {
      section: 'cloudflareConnection',
      baseRevision: 1,
      values: { clientId: '', replacementSecret: '' },
    });
    expect(snapshots(await cloudflareResponse.text()).at(-1).run.state).toBe('succeeded');
    expect(await kv.get(SETUP_KEYS.CLOUDFLARE_OAUTH_CLIENT_ID)).toBeNull();
  });

  it.each([
    {}, { ONBOARDING_LANDING_PAGE: 'active' }, { SAAS_MODE: 'active' }, { ENTERPRISE_MODE: 'active' },
  ])('REQ-SETUP-024: preserves saved OAuth secrets when replacements are blank in %j', async overrides => {
    const { app, kv } = createApp(overrides);
    await kv.put(SETUP_KEYS.GITHUB_APP_CLIENT_SECRET, 'saved-github-app-secret');
    await kv.put(SETUP_KEYS.GITHUB_OAUTH_CLIENT_SECRET, 'saved-github-oauth-secret');
    await kv.put(SETUP_KEYS.CLOUDFLARE_OAUTH_CLIENT_SECRET, 'saved-cloudflare-oauth-secret');

    const githubResponse = await post(app, {
      section: 'github',
      baseRevision: 0,
      values: {
        providerType: 'app',
        appClientId: '',
        appReplacementSecret: '',
        oauthClientId: '',
        oauthReplacementSecret: '',
      },
    });
    expect(snapshots(await githubResponse.text()).at(-1).run.state).toBe('succeeded');
    expect(await kv.get(SETUP_KEYS.GITHUB_APP_CLIENT_SECRET)).toBe('saved-github-app-secret');
    expect(await kv.get(SETUP_KEYS.GITHUB_OAUTH_CLIENT_SECRET)).toBe('saved-github-oauth-secret');

    const cloudflareResponse = await post(app, {
      section: 'cloudflareConnection',
      baseRevision: 1,
      values: { clientId: '', replacementSecret: '' },
    });
    expect(snapshots(await cloudflareResponse.text()).at(-1).run.state).toBe('succeeded');
    expect(await kv.get(SETUP_KEYS.CLOUDFLARE_OAUTH_CLIENT_SECRET)).toBe('saved-cloudflare-oauth-secret');
  });

  it('continues persisted execution after the response observer disconnects', async () => {
    const { app, kv, env } = createApp();
    let background: Promise<unknown> | undefined;
    const response = await app.fetch(new Request('http://localhost/admin/configuration-runs', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ section: 'github', baseRevision: 0, values: githubValues }),
    }), env, { waitUntil: (promise: Promise<unknown>) => { background = promise; } } as unknown as ExecutionContext);
    const reader = response.body!.getReader();
    await reader.read();
    await reader.cancel();
    expect(background).toBeDefined();
    await background;
    expect(await kv.get(ADMIN_CONFIGURATION_KEYS.REVISION)).toBe('1');
    expect(await kv.get(ADMIN_CONFIGURATION_KEYS.ACTIVE_RUN)).toBeNull();
  });

  it('rechecks revision after admission and fails before external work when the race is lost', async () => {
    const { app, kv } = createApp();
    let revisionReads = 0;
    vi.mocked(kv.get).mockImplementation(async (key, type) => {
      if (key === ADMIN_CONFIGURATION_KEYS.REVISION) return revisionReads++ === 0 ? null : '1';
      const raw = kv._store.get(key) ?? null;
      if (type === 'json' && raw) return JSON.parse(raw);
      return raw;
    });

    const response = await post(app, { section: 'github', baseRevision: 0, values: githubValues });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('application/x-ndjson');
    const events = snapshots(await response.text());
    expect(events[0].run.state).toBe('queued');
    expect(events.at(-1).run).toMatchObject({
      state: 'failed',
      error: { code: 'configuration_revision_conflict' },
      tasks: [{ id: 'configure_github', state: 'skipped' }],
    });
    expect(await kv.get(SETUP_KEYS.GITHUB_PROVIDER_TYPE)).toBeNull();
    expect(await kv.get(ADMIN_CONFIGURATION_KEYS.ACTIVE_RUN)).toBeNull();
  });

  it('REQ-SETUP-018 AC2: an admitted revision conflict leaves Domain and Access provider state unchanged', async () => {
    const { app, kv } = createApp({
      CLOUDFLARE_API_TOKEN: 'cloudflare-token', CLOUDFLARE_WORKER_NAME: 'codeflare-integration',
    });
    await kv.put(SETUP_KEYS.ACCOUNT_ID, 'account-1');
    await kv.put(SETUP_KEYS.CUSTOM_DOMAIN, 'saved.example.com');
    await kv.put('user:admin@example.com', JSON.stringify({ role: 'admin' }));
    const providerState = { domain: 'saved.example.com', accessDomain: 'saved.example.com' };
    setupOperations.configureCustomDomain.mockImplementation(async () => { providerState.domain = 'new.example.com'; });
    setupOperations.createAccessApp.mockImplementation(async () => { providerState.accessDomain = 'new.example.com'; });
    const get = kv.get.getMockImplementation()!;
    kv.get.mockImplementation(async (key, type) => {
      const value = await get(key, type);
      if (key === ADMIN_CONFIGURATION_KEYS.REVISION && !kv._store.has(key)) {
        // The first revision lookup sees 0; a concurrent update commits before
        // the admitted run's pre-work lookup.
        kv._store.set(key, '1');
      }
      return value;
    });
    try {
      const response = await post(app, {
        section: 'domain', baseRevision: 0, values: { customDomain: 'new.example.com' },
      });
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain('application/x-ndjson');
      const events = snapshots(await response.text());
      expect(events[0].run.state).toBe('queued');
      expect(events.at(-1).run).toMatchObject({
        state: 'failed', error: { code: 'configuration_revision_conflict' },
        tasks: [
          { id: 'configure_custom_domain', state: 'skipped' },
          { id: 'create_access_app', state: 'skipped' },
        ],
      });
      expect(providerState).toEqual({ domain: 'saved.example.com', accessDomain: 'saved.example.com' });
      expect(await kv.get(SETUP_KEYS.CUSTOM_DOMAIN)).toBe('saved.example.com');
      expect(await kv.get(ADMIN_CONFIGURATION_KEYS.REVISION)).toBe('1');
      expect(await kv.get(ADMIN_CONFIGURATION_KEYS.ACTIVE_RUN)).toBeNull();
    } finally {
      setupOperations.configureCustomDomain.mockImplementation(async () => {});
      setupOperations.createAccessApp.mockImplementation(async () => {});
    }
  });

  it('reconnects to the same run shape and lists Activity newest-first with a stable cursor', async () => {
    const { app } = createApp();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);
    let first: any;
    let second: any;
    try {
      first = snapshots(await (await post(app, { section: 'github', baseRevision: 0, values: githubValues })).text()).at(-1).run;
      clock.mockReturnValue(1_800_000_010_000);
      second = snapshots(await (await post(app, { section: 'github', baseRevision: 1, values: githubValues })).text()).at(-1).run;
    } finally {
      clock.mockRestore();
    }

    const reconnect = await app.request(`/admin/configuration-runs/${encodeURIComponent(first.runId)}`);
    expect(reconnect.status).toBe(200);
    expect(await reconnect.json()).toEqual(first);

    const pageOne = await (await app.request('/admin/configuration-runs?limit=1')).json() as any;
    expect(pageOne.items).toEqual([second]);
    expect(pageOne.nextCursor).toBe(second.runId);
    const pageTwo = await (await app.request(`/admin/configuration-runs?limit=1&cursor=${encodeURIComponent(pageOne.nextCursor)}`)).json() as any;
    expect(pageTwo.items).toEqual([first]);
  });

  it('REQ-AUTH-015: Access Apply marks new accounts without changing prior setup or granting approval', async () => {
    const { app, kv } = createApp({
      ONBOARDING_LANDING_PAGE: 'active', CLOUDFLARE_WORKER_NAME: 'codeflare-integration',
      CONTAINER: {
        idFromName: () => ({ toString: () => 'bucket-owner-id' }),
        get: () => ({ claimBucketOwner: async () => 'owned' }),
      } as unknown as Env['CONTAINER'],
    });
    kv._set('user:admin@example.com', { role: 'admin' });
    kv._set('user:done@example.com', { role: 'user', addedAt: '2026-01-01T00:00:00Z', onboardingComplete: true });
    kv._set('user:waiting@example.com', { role: 'user', subscriptionTier: 'pending' });
    app.route('/user', userProfileRoutes);
    expect((await app.request('/user/onboarding-complete', { method: 'POST' })).status).toBe(200);
    const response = await post(app, {
      section: 'access', baseRevision: 0, values: {
        adminUsers: ['admin@example.com'],
        allowedUsers: ['admin@example.com', 'done@example.com', 'waiting@example.com', 'New@example.com'],
      },
    });
    expect(response.status).toBe(200);
    expect(snapshots(await response.text()).at(-1).run.state).toBe('succeeded');
    expect(await kv.get('user:new@example.com', 'json')).toMatchObject({ role: 'user', addedAt: expect.any(String), onboardingComplete: false });
    const admin = await kv.get('user:admin@example.com', 'json');
    expect(admin).not.toHaveProperty('onboardingComplete');
    expect(admin).not.toHaveProperty('addedAt');
    expect(await (await app.request('/user')).json()).toMatchObject({ onboardingComplete: true });
    expect(await kv.get('user:done@example.com', 'json')).toMatchObject({ addedAt: '2026-01-01T00:00:00Z', onboardingComplete: true });
    const waiting = await kv.get('user:waiting@example.com', 'json');
    expect(waiting).toMatchObject({ subscriptionTier: 'pending' });
    expect(waiting).not.toHaveProperty('onboardingComplete');
  });

  it('executes only bounded Access operations', async () => {
    const { app, kv } = createApp({
      ENTERPRISE_MODE: 'active',
      CLOUDFLARE_API_TOKEN: 'cloudflare-token',
      CLOUDFLARE_WORKER_NAME: 'codeflare-integration',
      CONTAINER: {
        idFromName: vi.fn(() => ({ toString: () => 'bucket-owner-id' })),
        get: vi.fn(() => ({ claimBucketOwner: vi.fn(async () => 'owned') })),
      } as unknown as Env['CONTAINER'],
    });
    await kv.put(SETUP_KEYS.ACCOUNT_ID, 'account-1');
    await kv.put(SETUP_KEYS.CUSTOM_DOMAIN, 'admin.example.com');
    vi.mocked(kv.put).mockClear();

    const response = await post(app, {
      section: 'access',
      baseRevision: 0,
      values: {
        adminUsers: ['admin@example.com'],
        userAccessGroups: ['engineering'],
        adminAccessGroups: ['administrators'],
      },
    });
    expect(response.status).toBe(200);
    const terminal = snapshots(await response.text()).at(-1).run;
    expect(terminal.state).toBe('succeeded');
    expect(terminal.tasks.map((task: any) => task.id)).toEqual([
      'store_access_users', 'configure_access_groups', 'create_access_app',
    ]);
    expect(await kv.get('user:admin@example.com', 'json')).toMatchObject({ role: 'admin', onboardingComplete: false });
    expect(await kv.get(SETUP_KEYS.ENTERPRISE_ACCESS_GROUP)).toBe('engineering');
    expect(await kv.get(SETUP_KEYS.ENTERPRISE_ADMIN_ACCESS_GROUP)).toBe('administrators');
    expect(setupOperations.createAccessApp).toHaveBeenCalledOnce();
    expect(setupOperations.configureCustomDomain).not.toHaveBeenCalled();
    expect(kv.put).not.toHaveBeenCalledWith(SETUP_KEYS.R2_ENDPOINT, expect.anything());
    expect(kv.put).not.toHaveBeenCalledWith(SETUP_KEYS.COMPLETE, expect.anything());
  });

  it('keeps Domain work coupled to its existing domain and Access operations', async () => {
    const { app, kv } = createApp({
      CLOUDFLARE_API_TOKEN: 'cloudflare-token',
      CLOUDFLARE_WORKER_NAME: 'codeflare-integration',
    });
    await kv.put(SETUP_KEYS.ACCOUNT_ID, 'account-1');
    await kv.put('user:admin@example.com', JSON.stringify({ role: 'admin' }));
    vi.mocked(kv.put).mockClear();

    const response = await post(app, {
      section: 'domain', baseRevision: 0, values: { customDomain: 'new.example.com' },
    });
    expect(response.status).toBe(200);
    expect(snapshots(await response.text()).at(-1).run.state).toBe('succeeded');
    expect(setupOperations.configureCustomDomain).toHaveBeenCalledOnce();
    expect(setupOperations.createAccessApp).toHaveBeenCalledOnce();
    expect(await kv.get(SETUP_KEYS.CUSTOM_DOMAIN)).toBe('new.example.com');
    expect(kv.put).not.toHaveBeenCalledWith(SETUP_KEYS.R2_ENDPOINT, expect.anything());
    expect(kv.put).not.toHaveBeenCalledWith(SETUP_KEYS.COMPLETE, expect.anything());
  });

  it.each([
    { storage: 'encrypted', encryptionKey: Buffer.alloc(32, 7).toString('base64') },
    { storage: 'AD32 plaintext', encryptionKey: undefined },
  ])('REQ-BROWSER-007 AC1–3: saves and logically reads back a token after blank Save ($storage)', async ({ encryptionKey }) => {
    const { app, kv, env } = createApp({ ENTERPRISE_MODE: 'active', ENCRYPTION_KEY: encryptionKey });
    const token = 'synthetic-browser-rendering-token';
    const accountId = 'synthetic-browser-account';
    const cryptoKey = await getOrImportKey(env);
    const saved = await post(app, { section: 'browserRendering', baseRevision: 0,
      values: { accountId, replacementToken: token } });
    expect(saved.status).toBe(200);
    const savedRun = snapshots(await saved.text()).at(-1).run;
    expect(savedRun).toMatchObject({ state: 'succeeded' });
    const stored = await kv.get(SETUP_KEYS.BROWSER_RENDER_TOKEN) as string;
    if (encryptionKey) {
      expect(stored.startsWith('v1:')).toBe(true);
      expect(stored).not.toContain(token);
    } else expect(JSON.parse(stored)).toEqual({ token });
    expect(await getEnterpriseBrowserCreds(env, cryptoKey)).toEqual({ token, accountId });
    const blankSaved = await post(app, { section: 'browserRendering', baseRevision: savedRun.resultingRevision,
      values: { accountId, replacementToken: '' } });
    expect(blankSaved.status).toBe(200);
    expect(snapshots(await blankSaved.text()).at(-1).run).toMatchObject({ state: 'succeeded' });
    expect(await getEnterpriseBrowserCreds(env, cryptoKey)).toEqual({ token, accountId });
  });

  it('applies AI routing and Browser Run without clobbering saved credentials', async () => {
    const ai = createApp({
      ENTERPRISE_MODE: 'active',
      AIG_TOKEN: 'deployment-token',
      ENCRYPTION_KEY: Buffer.alloc(32, 5).toString('base64'),
    });
    ai.kv._set(SETUP_KEYS.REASONING_CONFIGURATION, verifiedRoutingConfiguration({ schemaVersion: 1, customProfileRevisions: [], routeAssignments: { claude: { activeProfile: getBuiltInProfileRef('workers-ai-glm-thinking') } } }, { gatewayUrl: routingGatewayUrl, token: 'deployment-token' }));
    const aiResponse = await post(ai.app, {
      section: 'aiRouting',
      baseRevision: 0,
      values: {
        gatewayUrl: routingGatewayUrl,
        replacementToken: '',
        dynamicRoutes: ['claude'],
        defaultRoute: { route: 'claude', reasoning: 'medium' },
        routeContextWindows: { claude: 200000 },
        routeReasoningProfiles: { claude: 'workers-ai-glm-thinking' },
        groupRouting: [{ accessGroup: 'engineering', routes: ['claude'], defaultRoute: 'claude', reasoning: 'medium' }],
      },
      confirmedWarnings: ['reasoning_profile_unverified'],
    });
    expect(aiResponse.status).toBe(200);
    expect(snapshots(await aiResponse.text()).at(-1).run.state).toBe('succeeded');
    expect(await ai.kv.get(SETUP_KEYS.AIG_GATEWAY_URL)).toBe(routingGatewayUrl);
    expect(await ai.kv.get(SETUP_KEYS.DYNAMIC_ROUTES)).toBe(JSON.stringify(['claude']));
    expect(JSON.parse(await ai.kv.get(SETUP_KEYS.ROUTE_CONTEXT_WINDOWS) as string)).toEqual({ claude: 200000 });
    expect(JSON.parse(await ai.kv.get(SETUP_KEYS.REASONING_CONFIGURATION) as string)).toMatchObject({
      routeAssignments: { claude: { activeProfile: getBuiltInProfileRef('workers-ai-glm-thinking') } },
    });
    expect(ai.kv.put).not.toHaveBeenCalledWith(SETUP_KEYS.AIG_TOKEN, expect.anything(), expect.anything());

    const browser = createApp({ ENTERPRISE_MODE: 'active' });
    await browser.kv.put(SETUP_KEYS.BROWSER_RENDER_TOKEN, JSON.stringify({ encrypted: 'saved-token' }));
    vi.mocked(browser.kv.put).mockClear();
    const browserResponse = await post(browser.app, {
      section: 'browserRendering',
      baseRevision: 0,
      values: { accountId: 'browser-account', replacementToken: '' },
    });
    expect(browserResponse.status).toBe(200);
    expect(snapshots(await browserResponse.text()).at(-1).run.state).toBe('succeeded');
    expect(await browser.kv.get(SETUP_KEYS.BROWSER_RENDER_ACCOUNT_ID)).toBe('browser-account');
    expect(browser.kv.put).not.toHaveBeenCalledWith(SETUP_KEYS.BROWSER_RENDER_TOKEN, expect.anything(), expect.anything());
  });

  it.each([undefined, 'administrator'] as const)('REQ-ENTERPRISE-038: retains exact %s verification through confirmed Save and configuration GET', async (method) => {
    const { app, kv } = createApp({ ENTERPRISE_MODE: 'active', AIG_TOKEN: 'deployment-test-token' });
    const ref = getBuiltInProfileRef('workers-ai-kimi-k-thinking');
    const configuration = verifiedRoutingConfiguration({ schemaVersion: 1, customProfileRevisions: [], routeAssignments: {
      general_usage: { activeProfile: ref, routeVersion: 'route-v2', legs: [{
        nodeId: 'primary', provider: 'workers-ai', declaredModel: '@cf/moonshotai/kimi-k2.5', profileRef: ref,
        evidence: { current: true, toolReplay: true, ingress: 'ai-gateway-chat-completions', status: 'Verified' },
      }] },
    } }, { gatewayUrl: routingGatewayUrl, token: 'deployment-test-token' });
    if (method) configuration.routeAssignments.general_usage.verification!.method = method;
    const checkId = await issueRouteCheck(kv as unknown as KVNamespace, 'general_usage', configuration.routeAssignments.general_usage.verification!);
    const values = { gatewayUrl: routingGatewayUrl, replacementToken: '',
      dynamicRoutes: ['general_usage'], defaultRoute: { route: 'general_usage', reasoning: 'medium' },
      routeContextWindows: { general_usage: 256000 }, groupRouting: [{ accessGroup: 'engineering', routes: ['general_usage'], defaultRoute: 'general_usage', reasoning: 'medium' }], reasoningConfiguration: configuration, routeChecks: { general_usage: checkId } };
    const response = await post(app, { section: 'aiRouting', baseRevision: 0, values, confirmedWarnings: method ? ['administrator_confirmed'] : ['reasoning_profile_unverified'] });
    expect(response.status).toBe(200);
    const events = snapshots(await response.text());
    expect(events[events.length - 1].run).toMatchObject({ state: 'succeeded', resultingRevision: 1 });
    expect(JSON.parse(await kv.get(SETUP_KEYS.REASONING_CONFIGURATION) as string)).toEqual(configuration);
    const reload = await app.request('/admin/configuration');
    expect(reload.status).toBe(200);
    expect((await reload.json() as any).sections.aiRouting.reasoningConfiguration).toEqual(configuration);
  });

  it('REQ-ENTERPRISE-031: persists named custom revisions and exact assignments through Save→GET and preserves the catalog when legacy saves omit it', async () => {
    const { app, kv } = createApp({ ENTERPRISE_MODE: 'active' });
    const savedToken = JSON.stringify({ token: 'saved-gateway-ciphertext' });
    await kv.put(SETUP_KEYS.AIG_TOKEN, savedToken);
    const old = normalizeCustomProfile({
      schemaVersion: 1, id: 'custom-retained', name: 'Unrelated retained profile', revision: 1, enabled: true,
      supportedLevels: ['low'], removePaths: ['reasoning_effort'],
      levels: { low: [{ path: 'reasoning_effort', value: 'low' }] },
      offSemantics: { status: 'unsupported' },
    });
    const named = normalizeCustomProfile({
      schemaVersion: 1, id: 'custom-discovered', name: 'My discovered low mode', revision: 1, enabled: true,
      supportedLevels: ['low'], removePaths: ['reasoning_effort'],
      levels: { low: [{ path: 'reasoning_effort', value: 'low' }] },
      offSemantics: { status: 'unsupported' },
    });
    const exactRef = { id: named.id, revision: named.revision, hash: named.hash };
    const initialRef = getBuiltInProfileRef('openai-gpt-chat-tools-reasoning');
    const otherRoute = {
      activeProfile: getBuiltInProfileRef('workers-ai-glm-thinking'), routeVersion: 'other-route-v1',
      legs: [{ nodeId: 'primary', provider: 'workers-ai', declaredModel: 'opaque-backend',
        profileRef: getBuiltInProfileRef('workers-ai-glm-thinking') }],
    };
    await kv.put(SETUP_KEYS.REASONING_CONFIGURATION, JSON.stringify({
      schemaVersion: 1, customProfileRevisions: [old],
      routeAssignments: { mapped: { activeProfile: initialRef }, other: otherRoute },
    }));
    const values = {
      gatewayUrl: routingGatewayUrl, replacementToken: '',
      dynamicRoutes: ['mapped', 'other'], defaultRoute: { route: 'mapped', reasoning: 'low' },
      routeContextWindows: { mapped: 32768, other: 32768 }, groupRouting: [{ accessGroup: 'engineering', routes: ['mapped', 'other'], defaultRoute: 'mapped', reasoning: 'low' }],
    };
    const configuration = {
      schemaVersion: 1, customProfileRevisions: [old, named],
      routeAssignments: { mapped: { activeProfile: exactRef }, other: otherRoute },
    };
    const save = async (baseRevision: number, submitted: Record<string, unknown>) => {
      const input = submitted.reasoningConfiguration ?? { ...configuration, routeAssignments: Object.fromEntries(Object.entries(submitted.routeReasoningProfiles as Record<string, string>).map(([route, id]) => [route, route === 'other' ? otherRoute : { activeProfile: getBuiltInProfileRef(id as Parameters<typeof getBuiltInProfileRef>[0]) }])) };
      const checked = verifiedRoutingConfiguration(input, { gatewayUrl: routingGatewayUrl, token: 'saved-gateway-ciphertext' });
      const routeChecks = Object.fromEntries(await Promise.all(Object.entries(checked.routeAssignments).map(async ([route, assignment]) => [route, await issueRouteCheck(kv as unknown as KVNamespace, route, assignment.verification!)])));
      const response = await post(app, {
        section: 'aiRouting', baseRevision, values: { ...values, ...submitted, routeChecks },
        confirmedWarnings: ['reasoning_profile_unverified'],
      });
      expect(response.status).toBe(200);
      const text = await response.text();
      expect(snapshots(text).at(-1).run).toMatchObject({
        state: 'succeeded', resultingRevision: baseRevision + 1,
        tasks: expect.arrayContaining([{ id: 'configure_model_routing', state: 'succeeded',
          startedAt: expect.any(String), completedAt: expect.any(String) }]),
      });
      expect(text).not.toContain('saved-gateway-ciphertext');
    };
    const reload = async (revision: number, expected: unknown) => {
      const response = await app.request('/admin/configuration');
      expect(response.status).toBe(200);
      const text = await response.text();
      const body = JSON.parse(text);
      expect(body.revision).toBe(revision);
      const checked = verifiedRoutingConfiguration(expected, { gatewayUrl: routingGatewayUrl, token: 'saved-gateway-ciphertext' });
      expect(body.sections.aiRouting.reasoningConfiguration).toMatchObject({ ...checked, routeAssignments: Object.fromEntries(Object.entries(checked.routeAssignments).map(([route, assignment]) => [route, { ...assignment, verification: { ...assignment.verification, checkedAt: expect.any(String) } }])) });
      expect(JSON.parse(await kv.get(SETUP_KEYS.REASONING_CONFIGURATION) as string)).toEqual(body.sections.aiRouting.reasoningConfiguration);
      expect(body.sections.aiRouting.tokenState).toBe('administration');
      expect(text).not.toContain('saved-gateway-ciphertext');
      expect(await kv.get(SETUP_KEYS.AIG_TOKEN)).toBe(savedToken);
    };

    const unconfirmed = await post(app, { section: 'aiRouting', baseRevision: 0,
      values: { ...values, reasoningConfiguration: configuration } });
    expect(unconfirmed.status).toBe(400);
    expect(await unconfirmed.json()).toMatchObject({ code: 'validation_error' });
    await save(0, { reasoningConfiguration: configuration });
    await reload(1, configuration);

    const manual = { ...configuration, routeAssignments: {
      mapped: { activeProfile: initialRef }, other: otherRoute,
    } };
    await save(1, { reasoningConfiguration: manual });
    await reload(2, manual);

    // An older form can submit only IDs. Omission is not permission to collect
    // the now-unassigned discovered revision or unrelated catalog entries.
    const chosen = getBuiltInProfileRef('workers-ai-kimi-k-thinking');
    const legacy = { routeReasoningProfiles: { mapped: chosen.id, other: otherRoute.activeProfile.id } };
    const legacyUpdated = { ...manual, routeAssignments: { mapped: { activeProfile: chosen }, other: otherRoute } };
    await save(2, legacy);
    await reload(3, legacyUpdated);
    const stale = await post(app, { section: 'aiRouting', baseRevision: 2, values: { ...values, ...legacy } });
    expect(stale.status).toBe(409);
    await reload(3, legacyUpdated);
  });

  it('REQ-ENTERPRISE-031: retains an already assigned exact custom revision on ID-only saves without choosing a newer revision', async () => {
    const { app, kv } = createApp({ ENTERPRISE_MODE: 'active', AIG_TOKEN: 'deployment-secret' });
    const draft = {
      schemaVersion: 1, id: 'custom-low', name: 'Custom low', enabled: true,
      supportedLevels: ['low'], removePaths: [], levels: { low: [{ path: 'reasoning_effort', value: 'low' }] },
      offSemantics: { status: 'unsupported' },
    };
    const first = normalizeCustomProfile({ ...draft, revision: 1 });
    const newer = normalizeCustomProfile({ ...draft, revision: 2 });
    const configuration = verifiedRoutingConfiguration({
      schemaVersion: 1, customProfileRevisions: [first, newer],
      routeAssignments: { mapped: { activeProfile: { id: first.id, revision: first.revision, hash: first.hash } } },
    }, { gatewayUrl: routingGatewayUrl, token: 'deployment-secret' });
    await kv.put(SETUP_KEYS.REASONING_CONFIGURATION, JSON.stringify(configuration));
    const response = await post(app, {
      section: 'aiRouting', baseRevision: 0, confirmedWarnings: ['reasoning_profile_unverified'],
      values: {
        gatewayUrl: routingGatewayUrl, replacementToken: '',
        dynamicRoutes: ['mapped'], defaultRoute: { route: 'mapped', reasoning: 'low' },
        routeContextWindows: { mapped: 32768 }, groupRouting: [{ accessGroup: 'engineering', routes: ['mapped'], defaultRoute: 'mapped', reasoning: 'low' }], routeReasoningProfiles: { mapped: first.id },
      },
    });
    expect(response.status).toBe(200);
    expect(snapshots(await response.text()).at(-1).run.state).toBe('succeeded');
    const reloaded = await app.request('/admin/configuration');
    expect(reloaded.status).toBe(200);
    expect((await reloaded.json() as any).sections.aiRouting.reasoningConfiguration).toEqual(configuration);

    const missingExactRef = await post(app, {
      section: 'aiRouting', baseRevision: 1, confirmedWarnings: ['reasoning_profile_unverified'],
      values: {
        gatewayUrl: routingGatewayUrl, replacementToken: '',
        dynamicRoutes: ['new-route'], defaultRoute: { route: 'new-route', reasoning: 'low' },
        routeContextWindows: { 'new-route': 32768 }, groupRouting: [{ accessGroup: 'engineering', routes: ['new-route'], defaultRoute: 'new-route', reasoning: 'low' }], routeReasoningProfiles: { 'new-route': first.id },
      },
    });
    expect(missingExactRef.status).toBe(400);
    expect(await missingExactRef.json()).toMatchObject({ code: 'validation_error', fields: {
      reasoningConfiguration: ['Custom profile assignment requires an exact revision in reasoningConfiguration'],
    } });
    expect(JSON.parse(await kv.get(SETUP_KEYS.REASONING_CONFIGURATION) as string)).toEqual(configuration);
    expect(await kv.get(ADMIN_CONFIGURATION_KEYS.REVISION)).toBe('1');
  });

  it.each(['remove', 'disable'])('REQ-ENTERPRISE-043: preserves unrelated canonical custom revisions across %s drafts', async (operation) => {
    const { app, kv } = createApp({ ENTERPRISE_MODE: 'active', AIG_TOKEN: 'deployment-secret' });
    const draft = {
      schemaVersion: 1, id: 'custom-unused', name: 'Unused profile', revision: 1, enabled: true,
      supportedLevels: ['low'], removePaths: [], levels: { low: [{ path: 'reasoning_effort', value: 'low' }] },
      offSemantics: { status: 'unsupported' },
    };
    const custom = normalizeCustomProfile(draft);
    const routeAssignments = verifiedRoutingConfiguration({ schemaVersion: 1, customProfileRevisions: [], routeAssignments: { mapped: { activeProfile: getBuiltInProfileRef('openai-gpt-chat-tools-reasoning') } } }, { gatewayUrl: routingGatewayUrl, token: 'deployment-secret' }).routeAssignments;
    await kv.put(SETUP_KEYS.REASONING_CONFIGURATION, JSON.stringify({
      schemaVersion: 1, customProfileRevisions: [custom], routeAssignments,
    }));
    const proposed = { schemaVersion: 1, routeAssignments,
      customProfileRevisions: operation === 'remove' ? [] : [normalizeCustomProfile({ ...draft, revision: 2, enabled: false })],
    };
    const response = await post(app, {
      section: 'aiRouting', baseRevision: 0, confirmedWarnings: ['reasoning_profile_unverified'],
      values: {
        gatewayUrl: routingGatewayUrl, replacementToken: '',
        dynamicRoutes: ['mapped'], defaultRoute: { route: 'mapped', reasoning: 'low' },
        routeContextWindows: { mapped: 32768 }, groupRouting: [{ accessGroup: 'engineering', routes: ['mapped'], defaultRoute: 'mapped', reasoning: 'low' }], reasoningConfiguration: proposed,
      },
    });
    expect(response.status).toBe(200);
    expect(snapshots(await response.text()).at(-1).run.state).toBe('succeeded');
    const reloaded = await app.request('/admin/configuration');
    expect(reloaded.status).toBe(200);
    expect((await reloaded.json() as any).sections.aiRouting.reasoningConfiguration).toEqual({ ...proposed, customProfileRevisions: [...proposed.customProfileRevisions, custom], fallbackRouting: { enabled: false } });
  });

  it('marks a stale prior run interrupted before admitting new work', async () => {
    const { app, kv } = createApp();
    const prior = {
      version: 1,
      runId: '0000000000001:prior',
      section: 'github',
      baseRevision: 0,
      initiatedBy: 'admin@example.com',
      state: 'running',
      tasks: [{ id: 'configure_github', state: 'running' }],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    await kv.put(`${ADMIN_CONFIGURATION_KEYS.RUN_PREFIX}${prior.runId}`, JSON.stringify(prior));
    await kv.put(ADMIN_CONFIGURATION_KEYS.ACTIVE_RUN, JSON.stringify({
      runId: prior.runId,
      updatedAt: '2026-01-01T00:00:00.000Z',
      expiresAt: '2026-01-01T00:15:00.000Z',
    }));

    expect((await post(app, { section: 'github', baseRevision: 0, values: githubValues })).status).toBe(200);
    const recovered = JSON.parse(await kv.get(`${ADMIN_CONFIGURATION_KEYS.RUN_PREFIX}${prior.runId}`) as string);
    expect(recovered).toMatchObject({ state: 'interrupted', error: { code: 'configuration_run_interrupted', retryable: true } });
    expect(recovered.tasks[0].state).toBe('failed');
  });

  it('REQ-ENTERPRISE-043: recomputes observed-path warnings and requires explicit codes at the same base revision', async () => {
    const { app, kv } = createApp({ ENTERPRISE_MODE: 'active', AIG_GATEWAY_URL: routingGatewayUrl, AIG_TOKEN: 'deployment-token' });
    const ref = getBuiltInProfileRef('codeflare-inference-mesh-binary-thinking');
    const configuration = verifiedRoutingConfiguration({ schemaVersion: 1, customProfileRevisions: [], routeAssignments: {
      mesh: { activeProfile: ref, legs: ['primary', 'fallback'].map((nodeId) => ({ nodeId, provider: 'workers-ai', declaredModel: 'fixture-model', profileRef: ref })) },
    } }, { gatewayUrl: routingGatewayUrl, token: 'deployment-token' });
    const checkId = await issueRouteCheck(kv as unknown as KVNamespace, 'mesh', configuration.routeAssignments.mesh.verification!);
    const values = {
      gatewayUrl: routingGatewayUrl, replacementToken: '', dynamicRoutes: ['mesh'], defaultRoute: { route: 'mesh', reasoning: 'medium' },
      routeContextWindows: { mesh: 262144 }, groupRouting: [{ accessGroup: 'engineering', routes: ['mesh'], defaultRoute: 'mesh', reasoning: 'medium' }],
      reasoningConfiguration: configuration, routeChecks: { mesh: checkId },
    };
    const unconfirmed = await post(app, { section: 'aiRouting', baseRevision: 0, values, confirmedWarnings: ['reasoning_profile_unverified'] });
    expect(unconfirmed.status).toBe(400);
    expect(await unconfirmed.json()).toMatchObject({ code: 'configuration_warning_confirmation_required', warnings: [{ code: 'observed_path_only' }] });
    expect(await kv.get(SETUP_KEYS.REASONING_CONFIGURATION)).toBeNull();
    const confirmed = await post(app, { section: 'aiRouting', baseRevision: 0, values, confirmedWarnings: ['observed_path_only'] });
    expect(confirmed.status).toBe(200);
    expect(snapshots(await confirmed.text()).at(-1).run).toMatchObject({ state: 'succeeded', resultingRevision: 1 });
  });

  it('persists failure, skips remaining tasks, leaves revision unchanged, and releases admission', async () => {
    const { app, kv } = createApp({ ENTERPRISE_MODE: 'active' });
    vi.mocked(kv.put).mockImplementation(async (key, value) => {
      if (key === SETUP_KEYS.R2_SSE_DISABLED) throw new Error('provider unavailable: secret detail');
      kv._store.set(key, value);
    });

    const response = await post(app, {
      section: 'dataGovernance',
      baseRevision: 0,
      values: { governedMode: true, viewOnlyStorage: true },
    });
    expect(response.status).toBe(200);
    const terminal = snapshots(await response.text()).at(-1).run;
    expect(terminal.state).toBe('failed');
    expect(terminal.tasks).toEqual([
      expect.objectContaining({ id: 'configure_r2_sse', state: 'failed' }),
      expect.objectContaining({ id: 'configure_downloads_disabled', state: 'skipped' }),
      expect.objectContaining({ id: 'configure_sync_policy', state: 'skipped' }),
    ]);
    expect(terminal.error).toMatchObject({ retryable: true, operatorAction: expect.any(String) });
    expect(JSON.stringify(terminal)).not.toContain('secret detail');
    expect(await kv.get(ADMIN_CONFIGURATION_KEYS.REVISION)).toBeNull();
    expect(await kv.get(ADMIN_CONFIGURATION_KEYS.ACTIVE_RUN)).toBeNull();
  });
});
