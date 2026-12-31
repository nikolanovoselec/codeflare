import { brandingDb, initializeBranding } from '../helpers/branding-db';
import { patchBranding, resetDashboardTips } from '../../lib/branding-storage';
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { Env } from '../../types';
import type { AuthVariables } from '../../middleware/auth';
import { AppError } from '../../lib/error-types';
import { createMockKV } from '../helpers/mock-kv';
import { createMockSessionD1 } from '../helpers/mock-session-d1';
import { getDefaultTiers, resetTierConfigCache } from '../../lib/subscription';
import preferencesRoutes from '../../routes/preferences';

vi.mock('../../middleware/auth', () => ({
  authMiddleware: vi.fn(async (c: any, next: any) => {
    c.set('user', { email: 'test@example.com', authenticated: true, role: 'user' });
    c.set('bucketName', c.req.header('X-Test-Owner') ?? 'codeflare-test-user');
    return next();
  }),
}));

// Mock r2-seed and r2-config for preseed reconciliation tests
const { mockReconcileAgentConfigs, mockManagedExtensionsDocumentDigest, managedReleaseState, containerState } = vi.hoisted(() => ({
  mockReconcileAgentConfigs: vi.fn(async () => ({ written: [], skipped: [], deleted: [], warnings: [] })),
  mockManagedExtensionsDocumentDigest: vi.fn(async () => 'e'.repeat(64)),
  managedReleaseState: {
    active: null as any,
    cachedByDigest: new Map<string, { compressed: Uint8Array; release: { sequence: number } }>(),
  },
  containerState: {
    status: 'running',
    error: null as Error | null,
  },
}));
vi.mock('@cloudflare/containers', () => ({
  getContainer: vi.fn(() => ({
    getState: vi.fn(async () => {
      if (containerState.error) throw containerState.error;
      return { status: containerState.status };
    }),
  })),
}));
vi.mock('../../lib/r2-seed', async () => {
  const actual = await vi.importActual<typeof import('../../lib/r2-seed')>('../../lib/r2-seed');
  return {
    ...actual,
    reconcileAgentConfigs: mockReconcileAgentConfigs,
    managedExtensionsDocumentDigest: mockManagedExtensionsDocumentDigest,
  };
});
vi.mock('../../lib/r2-config', () => ({ getR2Config: vi.fn(async () => ({ accountId: 'test-account', endpoint: 'https://r2.test' })) }));
vi.mock('../../lib/managed-release-active', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/managed-release-active')>()),
  getActiveManagedRelease: vi.fn(async () => managedReleaseState.active ? ({
    digest: managedReleaseState.active.digest,
    pointer: { sequence: managedReleaseState.active.release.sequence },
    resourcePolicy: 'mutable',
  }) : null),
  getActiveVerifiedManagedRelease: vi.fn(async () => managedReleaseState.active),
  getCachedManagedReleaseByDigest: vi.fn(async (_env: Env, digest: string) => managedReleaseState.cachedByDigest.get(digest) ?? null),
}));

// REQ-AGENT-012: Fast CLI Start (Configurable)

describe('Preferences Routes', () => {
  let mockKV: ReturnType<typeof createMockKV>;

  beforeEach(() => {
    mockKV = createMockKV();
    resetTierConfigCache();
    mockReconcileAgentConfigs.mockClear();
    mockManagedExtensionsDocumentDigest.mockReset();
    mockManagedExtensionsDocumentDigest.mockResolvedValue('e'.repeat(64));
    managedReleaseState.active = null;
    managedReleaseState.cachedByDigest.clear();
    containerState.status = 'running';
    containerState.error = null;
  });

  function createTestApp(envOverrides: Partial<Env> = {}) {
    const app = new Hono<{ Bindings: Env; Variables: AuthVariables }>();

    app.use('*', async (c, next) => {
      c.env = {
        KV: mockKV as unknown as KVNamespace,
      USAGE_DB: createMockSessionD1(mockKV),
        ...envOverrides,
      } as Env;
      return next();
    });

    app.route('/preferences', preferencesRoutes);

    app.onError((err, c) => {
      if (err instanceof AppError) {
        return c.json(err.toJSON(), err.statusCode as ContentfulStatusCode);
      }
      return c.json({ error: 'Unexpected error' }, 500);
    });

    return app;
  }

  describe('REQ-AGENT-338: personal dashboard tips', () => {
    beforeAll(initializeBranding);
    beforeEach(async () => { await brandingDb.prepare('DELETE FROM deployment_branding').run(); });

    const request = async (owner: string, patch?: object, db = brandingDb) => {
      const app = createTestApp({ USAGE_DB: db });
      const response = await app.request('/preferences', {
        method: patch ? 'PATCH' : 'GET', headers: { 'Content-Type': 'application/json', 'X-Test-Owner': owner },
        body: patch && JSON.stringify(patch),
      });
      expect(response.status).toBe(200);
      return response.json();
    };

    it('REQ-SETUP-034: saves only the current account’s overrides and resets them without changing other preferences', async () => {
      await patchBranding(brandingDb, { allowPersonalOverrides: true });
      await request('alice', { showTips: true, fastStartEnabled: true });
      const color = { accentColor: '#123456' };
      expect(await request('alice', { appearance: color })).toMatchObject({ appearance: color });
      await request('alice', { appearance: { fontFamily: '', uiScale: 100 } });
      expect(await request('bob')).toMatchObject({ appearance: {} });
      await patchBranding(brandingDb, { allowPersonalOverrides: false });
      expect(await request('alice')).not.toHaveProperty('appearance');
      await patchBranding(brandingDb, { allowPersonalOverrides: true });
      expect(await request('alice')).toMatchObject({ appearance: { ...color, fontFamily: '', uiScale: 100 } });
      await request('alice', { appearance: null });
      expect(await request('alice')).toEqual({ appearance: {}, showTips: true, fastStartEnabled: true, tipsDefault: false, tipsRevision: 0 });
    });

    it('rejects disabled appearance writes and invalid or mixed personal edits before saving', async () => {
      const app = createTestApp({ USAGE_DB: brandingDb });
      const patch = (body: object) => app.request('/preferences', { method: 'PATCH',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      expect((await patch({ appearance: { uiScale: 100 } })).status).toBe(403);
      await patchBranding(brandingDb, { allowPersonalOverrides: true });
      for (const appearance of [{}, { fontFamily: 'alien' }, { uiScale: 95 }, { accentColor: 'red' }, { title: 'No' }, { owner: 'bob' }]) {
        expect((await patch({ appearance })).status).toBe(400);
      }
      expect((await patch({ appearance: null, showTips: true })).status).toBe(400);
      expect(await (await app.request('/preferences')).json()).toEqual({ appearance: {}, tipsDefault: false, tipsRevision: 0 });
    });

    it('keeps explicit choices across devices and default changes until a reset', async () => {
      expect(await request('alice', { fastStartEnabled: true })).not.toHaveProperty('showTips');
      await request('alice', { showTips: true });
      await request('bob', { showTips: false });
      await patchBranding(brandingDb, { tipsDefault: true });
      expect(await request('bob')).toMatchObject({ showTips: false, tipsDefault: true, tipsRevision: 0 });
      await patchBranding(brandingDb, { tipsDefault: false });
      expect(await request('alice')).toMatchObject({ showTips: true, fastStartEnabled: true, tipsRevision: 0 });
      await resetDashboardTips(brandingDb);
      expect(await request('alice')).toEqual({ fastStartEnabled: true, tipsDefault: false, tipsRevision: 1 });
      expect(await request('bob', { workspaceSyncEnabled: true })).not.toHaveProperty('showTips');
      expect(await request('bob')).toEqual({ workspaceSyncEnabled: true, tipsDefault: false, tipsRevision: 1 });
      expect(await request('bob', { showTips: true })).toMatchObject({ showTips: true, tipsRevision: 1 });
      expect(await request('bob')).toMatchObject({ showTips: true, tipsRevision: 1 });
    });

    it.each([true, false])('keeps both overlapping changes when tips are delayed: %s', async delayTips => {
      let resume!: () => void;
      let reached!: () => void;
      const hold = new Promise<void>(resolve => { resume = resolve; });
      const started = new Promise<void>(resolve => { reached = resolve; });
      const put = mockKV.put.getMockImplementation()!;
      mockKV.put.mockImplementation(async (key, value, options) => {
        const data = JSON.parse(value);
        if (delayTips ? data.showTips === false : data.workspaceSyncEnabled === true) {
          reached();
          await hold;
        }
        await put(key, value, options);
      });
      const tips = { showTips: false };
      const workspace = { workspaceSyncEnabled: true };
      const first = request('alice', delayTips ? tips : workspace);
      await started;
      try { await request('alice', delayTips ? workspace : tips); }
      finally { resume(); }
      await first;
      expect(await request('alice')).toMatchObject({ ...tips, ...workspace });
    });

    it('returns a committed choice even if policy reads become unavailable after saving', async () => {
      let unavailable = false;
      const db = { prepare(query: string) {
        if (unavailable) throw new Error('D1 unavailable after save');
        return brandingDb.prepare(query);
      } } as D1Database;
      const put = mockKV.put.getMockImplementation()!;
      mockKV.put.mockImplementation(async (key, value, options) => {
        await put(key, value, options);
        if (JSON.parse(value).showTips === true) unavailable = true;
      });
      const choice = { showTips: true, tipsRevision: 0 };
      expect(await request('alice', { showTips: true }, db)).toMatchObject(choice);
      expect(await request('alice')).toMatchObject(choice);
    });

    it('returns both saved values even when the previous general preferences are still cached', async () => {
      const previous = { fastStartEnabled: false, herdrEnabled: true };
      mockKV._set('user-prefs:alice', previous);
      const get = mockKV.get.getMockImplementation()!;
      mockKV.get.mockImplementation(async (key, type) => key === 'user-prefs:alice' ? previous : get(key, type));

      const edits = { showTips: false, fastStartEnabled: true };
      const expected = { ...previous, ...edits, tipsRevision: 0 };
      expect(await request('alice', edits)).toMatchObject(expected);
      mockKV.get.mockImplementation(get);
      expect(await request('alice')).toMatchObject(expected);
    });

    it('saves combined edits and keeps the choice on an unrelated patch', async () => {
      const both = { showTips: false, fastStartEnabled: true };
      expect(await request('alice', both)).toMatchObject(both);
      expect(await request('alice', { herdrEnabled: true })).toMatchObject({ ...both, herdrEnabled: true });
      expect(await request('alice')).toMatchObject({ ...both, herdrEnabled: true });
    });

    it('rejects invalid tips flags and client-supplied policy', async () => {
      const app = createTestApp({ USAGE_DB: brandingDb });
      for (const patch of [{ showTips: 'true' }, { showTips: null }, { tipsDefault: true }, { showTips: true, tipsRevision: 1 }]) {
        expect((await app.request('/preferences', { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(patch) })).status).toBe(400);
      }
      expect(await (await app.request('/preferences')).json()).toEqual({ tipsDefault: false, tipsRevision: 0 });
    });
  });

  // REQ-SESSION-014 (preferences endpoint; GET/PATCH for KV-backed user prefs)
  describe('GET /preferences / REQ-SESSION-014 (user-configurable auto-sleep timeout in settings)', () => {
    it('returns just the tips policy when no preferences are stored', async () => {
      const app = createTestApp();

      const res = await app.request('/preferences');

      expect(res.status).toBe(200);
      const body = await res.json() as Record<string, unknown>;
      expect(body).toEqual({ tipsDefault: false, tipsRevision: 0 });
    });

    it('returns stored preferences including workspaceSyncEnabled and Herdr choice', async () => {
      mockKV._set('user-prefs:codeflare-test-user', {
        lastAgentType: 'codex',
        workspaceSyncEnabled: true,
        herdrEnabled: true,
      });
      const app = createTestApp();

      const res = await app.request('/preferences');

      expect(res.status).toBe(200);
      const body = await res.json() as { lastAgentType?: string; workspaceSyncEnabled?: boolean; herdrEnabled?: boolean };
      expect(body.lastAgentType).toBe('codex');
      expect(body.workspaceSyncEnabled).toBe(true);
      expect(body.herdrEnabled).toBe(true);
    });

    it('omits internal reconciliation targets from client preferences', async () => {
      mockKV._set('user-prefs:codeflare-test-user', {
        workspaceSyncEnabled: true,
        managedEnvironmentReconciliation: {
          targets: [{ digest: 'a'.repeat(64), sequence: 1, mode: 'default' }],
        },
      });
      const app = createTestApp();

      const res = await app.request('/preferences');

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ workspaceSyncEnabled: true, tipsDefault: false, tipsRevision: 0 });
    });

    it('omits the removed preset preference from legacy stored records', async () => {
      mockKV._set('user-prefs:codeflare-test-user', {
        lastPresetId: 'legacy-preset',
        workspaceSyncEnabled: true,
      });
      const app = createTestApp();

      const res = await app.request('/preferences');

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ workspaceSyncEnabled: true, tipsDefault: false, tipsRevision: 0 });
    });
  });

  // REQ-SESSION-014 (PATCH merges into KV; rejects invalid types with VALIDATION_ERROR)
  describe('PATCH /preferences', () => {
    it('REQ-AGENT-019 AC4: saves a boolean strict graph default only for its owner', async () => {
      const app = createTestApp();
      const request = (owner: string, patch?: object) => app.request('/preferences', {
        method: patch ? 'PATCH' : 'GET', headers: { 'Content-Type': 'application/json', 'X-Test-Owner': owner },
        body: patch && JSON.stringify(patch),
      });
      expect((await request('alice', { strictGraphValidation: true })).status).toBe(200);
      expect((await request('alice', { fastStartEnabled: false })).status).toBe(200);
      expect((await request('alice', { strictGraphValidation: 'false' })).status).toBe(400);
      expect(await (await request('alice')).json()).toMatchObject({ strictGraphValidation: true, fastStartEnabled: false });
      expect(await (await request('bob')).json()).not.toHaveProperty('strictGraphValidation');
      expect(await (await request('alice', { strictGraphValidation: false })).json()).toMatchObject({ strictGraphValidation: false });
    });

    it.each(['chat', 'terminal'])('persists the Pi surface default %s independently of workspace and Herdr settings', async defaultPiSurface => {
      mockKV._set('user-prefs:codeflare-test-user', { defaultWorkspace: 'vscode', herdrEnabled: true });
      const app = createTestApp();
      const patch = (body: object) => app.request('/preferences', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const accepted = await patch({ defaultPiSurface });
      expect(accepted.status).toBe(200);
      expect(await accepted.json()).toMatchObject({ defaultPiSurface, defaultWorkspace: 'vscode', herdrEnabled: true });
      expect((await patch({ fastStartEnabled: true })).status).toBe(200);
      expect((await patch({ defaultPiSurface: 'vscode' })).status).toBe(400);
      expect(await (await app.request('/preferences')).json()).toMatchObject({
        defaultPiSurface, defaultWorkspace: 'vscode', herdrEnabled: true, fastStartEnabled: true,
      });
    });

    it('updates workspaceSyncEnabled and keeps existing fields', async () => {
      mockKV._set('user-prefs:codeflare-test-user', {
        lastAgentType: 'antigravity',
      });
      const app = createTestApp();

      const res = await app.request('/preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspaceSyncEnabled: true }),
      });

      expect(res.status).toBe(200);
      const body = await res.json() as { lastAgentType?: string; workspaceSyncEnabled?: boolean };
      expect(body.lastAgentType).toBe('antigravity');
      expect(body.workspaceSyncEnabled).toBe(true);
    });

    it('preserves internal reconciliation state without returning it to the client', async () => {
      const pending = {
        targets: [{ digest: 'a'.repeat(64), sequence: 1, mode: 'default' as const }],
      };
      mockKV._set('user-prefs:codeflare-test-user', {
        managedEnvironmentReconciliation: pending,
      });
      const app = createTestApp();

      const res = await app.request('/preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspaceSyncEnabled: true }),
      });

      expect(await res.json()).toEqual({ workspaceSyncEnabled: true });
      expect(await mockKV.get('user-prefs:codeflare-test-user', 'json')).toEqual({
        workspaceSyncEnabled: true,
        managedEnvironmentReconciliation: pending,
      });
    });

    it('persists the Herdr preference without changing unrelated fields', async () => {
      mockKV._set('user-prefs:codeflare-test-user', { lastAgentType: 'pi' });
      const app = createTestApp();

      const res = await app.request('/preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ herdrEnabled: true }),
      });

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ lastAgentType: 'pi', herdrEnabled: true });
      expect(await mockKV.get('user-prefs:codeflare-test-user', 'json')).toEqual({
        lastAgentType: 'pi',
        herdrEnabled: true,
      });
    });

    it('persists Herdr preference independently of existing session records', async () => {
      const sessionKey = 'session:codeflare-test-user:session12345678';
      const existingSession = { id: 'session12345678', terminalMode: 'classic' };
      mockKV._set(sessionKey, existingSession);
      const app = createTestApp();

      const res = await app.request('/preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ herdrEnabled: true }),
      });

      expect(res.status).toBe(200);
      expect(await mockKV.get(sessionKey, 'json')).toEqual(existingSession);
    });

    it('rejects a non-boolean Herdr preference', async () => {
      const app = createTestApp();
      const res = await app.request('/preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ herdrEnabled: 'yes' }),
      });
      expect(res.status).toBe(400);
    });

    it('accepts workspaceSyncEnabled false', async () => {
      const app = createTestApp();

      const res = await app.request('/preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspaceSyncEnabled: false }),
      });

      expect(res.status).toBe(200);
      const body = await res.json() as { workspaceSyncEnabled?: boolean };
      expect(body.workspaceSyncEnabled).toBe(false);
    });

    it('returns 400 for invalid workspaceSyncEnabled type', async () => {
      const app = createTestApp();

      const res = await app.request('/preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspaceSyncEnabled: 'yes' }),
      });

      expect(res.status).toBe(400);
      const body = await res.json() as { code?: string };
      expect(body.code).toBe('VALIDATION_ERROR');
    });

    it('rejects the removed preset preference', async () => {
      const app = createTestApp();

      const res = await app.request('/preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lastPresetId: 'legacy-preset' }),
      });

      expect(res.status).toBe(400);
      const body = await res.json() as { code?: string };
      expect(body.code).toBe('VALIDATION_ERROR');
    });

    it('removes the legacy preset field while merging current preferences', async () => {
      mockKV._set('user-prefs:codeflare-test-user', {
        lastAgentType: 'pi',
        lastPresetId: 'legacy-preset',
      });
      const app = createTestApp();

      const res = await app.request('/preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspaceSyncEnabled: true }),
      });

      expect(res.status).toBe(200);
      const expected = { lastAgentType: 'pi', workspaceSyncEnabled: true };
      expect(await res.json()).toEqual(expected);
      expect(await mockKV.get('user-prefs:codeflare-test-user', 'json')).toEqual(expected);
    });

    it('REQ-IDE-048 AC1: stores a Terminal default while preserving unrelated preferences', async () => {
      mockKV._set('user-prefs:codeflare-test-user', {
        lastAgentType: 'pi',
        sessionMode: 'advanced',
      });
      const app = createTestApp();

      const res = await app.request('/preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ defaultWorkspace: 'terminal' }),
      });

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        lastAgentType: 'pi',
        sessionMode: 'advanced',
        defaultWorkspace: 'terminal',
      });
    });

    it('REQ-IDE-048 AC1: accepts VS Code only for an Advanced preference', async () => {
      mockKV._set('user-prefs:codeflare-test-user', { sessionMode: 'advanced' });
      const app = createTestApp();

      const accepted = await app.request('/preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ defaultWorkspace: 'vscode' }),
      });
      expect(accepted.status).toBe(200);
      expect(await accepted.json()).toMatchObject({ defaultWorkspace: 'vscode' });

      mockKV._set('user-prefs:codeflare-test-user', { sessionMode: 'default' });
      const rejected = await app.request('/preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ defaultWorkspace: 'vscode' }),
      });
      expect(rejected.status).toBe(400);
      expect(await rejected.json()).toMatchObject({ code: 'VALIDATION_ERROR' });
    });

    it('REQ-IDE-048 AC1: rejects a stale Advanced preference after entitlement loss', async () => {
      mockKV._set('user-prefs:codeflare-test-user', { sessionMode: 'advanced' });
      const app = createTestApp({ SAAS_MODE: 'active' });

      const res = await app.request('/preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ defaultWorkspace: 'vscode' }),
      });

      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ code: 'VALIDATION_ERROR' });
    });

    it('REQ-IDE-048 AC1: resets VS Code default atomically when switching to Standard', async () => {
      mockKV._set('user-prefs:codeflare-test-user', {
        sessionMode: 'advanced',
        defaultWorkspace: 'vscode',
        workspaceSyncEnabled: true,
      });
      const app = createTestApp();

      const res = await app.request('/preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionMode: 'default' }),
      });

      expect(res.status).toBe(200);
      const expected = {
        sessionMode: 'default',
        defaultWorkspace: 'terminal',
        workspaceSyncEnabled: true,
      };
      expect(await res.json()).toMatchObject(expected);
      expect(await mockKV.get('user-prefs:codeflare-test-user', 'json')).toMatchObject(expected);
    });

    it('REQ-IDE-048 AC1: rejects invalid workspace values', async () => {
      const app = createTestApp();
      const res = await app.request('/preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ defaultWorkspace: 'browser' }),
      });
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ code: 'VALIDATION_ERROR' });
    });
  });

  // REQ-SESSION-008 AC1 (fastStartEnabled persisted across restart; 409 restart path stores it in DO storage)
  describe('fastStartEnabled preference / REQ-SESSION-008 (fast-start preference persists across restart)', () => {
    it('GET returns stored fastStartEnabled', async () => {
      mockKV._set('user-prefs:codeflare-test-user', {
        lastAgentType: 'codex',
        fastStartEnabled: true,
      });
      const app = createTestApp();

      const res = await app.request('/preferences');

      expect(res.status).toBe(200);
      const body = await res.json() as { lastAgentType?: string; fastStartEnabled?: boolean };
      expect(body.lastAgentType).toBe('codex');
      expect(body.fastStartEnabled).toBe(true);
    });

    it('PATCH updates fastStartEnabled and preserves other fields', async () => {
      mockKV._set('user-prefs:codeflare-test-user', {
        lastAgentType: 'antigravity',
        workspaceSyncEnabled: true,
      });
      const app = createTestApp();

      const res = await app.request('/preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fastStartEnabled: true }),
      });

      expect(res.status).toBe(200);
      const body = await res.json() as { lastAgentType?: string; workspaceSyncEnabled?: boolean; fastStartEnabled?: boolean };
      expect(body.lastAgentType).toBe('antigravity');
      expect(body.workspaceSyncEnabled).toBe(true);
      expect(body.fastStartEnabled).toBe(true);
    });

    it('PATCH accepts fastStartEnabled: false', async () => {
      const app = createTestApp();

      const res = await app.request('/preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fastStartEnabled: false }),
      });

      expect(res.status).toBe(200);
      const body = await res.json() as { fastStartEnabled?: boolean };
      expect(body.fastStartEnabled).toBe(false);
    });

    it('returns 400 for invalid fastStartEnabled type', async () => {
      const app = createTestApp();

      const res = await app.request('/preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fastStartEnabled: 'yes' }),
      });

      expect(res.status).toBe(400);
      const body = await res.json() as { code?: string };
      expect(body.code).toBe('VALIDATION_ERROR');
    });
  });

  // REQ-MEM-011 AC2 (sessionMode stored as 'default'|'advanced' in UserPreferences; PATCH validates the literal set)
  describe('sessionMode preference / REQ-MEM-011 (sessionMode preference persistence + preseed reconciliation)', () => {
    it('GET returns stored sessionMode', async () => {
      mockKV._set('user-prefs:codeflare-test-user', {
        lastAgentType: 'codex',
        sessionMode: 'advanced',
      });
      const app = createTestApp();

      const res = await app.request('/preferences');

      expect(res.status).toBe(200);
      const body = await res.json() as { sessionMode?: string };
      expect(body.sessionMode).toBe('advanced');
    });

    it('PATCH updates sessionMode to "default" and preserves other fields', async () => {
      mockKV._set('user-prefs:codeflare-test-user', {
        lastAgentType: 'antigravity',
        sessionMode: 'advanced',
      });
      const app = createTestApp();

      const res = await app.request('/preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionMode: 'default' }),
      });

      expect(res.status).toBe(200);
      const body = await res.json() as { lastAgentType?: string; sessionMode?: string };
      expect(body.lastAgentType).toBe('antigravity');
      expect(body.sessionMode).toBe('default');
    });

    it('PATCH updates sessionMode to "advanced"', async () => {
      const app = createTestApp();

      const res = await app.request('/preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionMode: 'advanced' }),
      });

      expect(res.status).toBe(200);
      const body = await res.json() as { sessionMode?: string };
      expect(body.sessionMode).toBe('advanced');
    });

    // REQ-SEC-015 AC2 (preferences-save side): in SaaS mode a non-Pro,
    // non-admin user PATCHing sessionMode='advanced' is rejected at validation
    // time so the stale preference can never be written to KV. The container
    // start path uses clampSessionModeToTier as a second defense; this test
    // covers the first one.
    it('REQ-SEC-015 AC2 (preferences save): SaaS-mode non-Pro user gets 400 trying to PATCH sessionMode=advanced', async () => {
      const app = new Hono<{ Bindings: Env; Variables: AuthVariables }>();
      app.use('*', async (c, next) => {
        c.env = {
          KV: mockKV as unknown as KVNamespace,
      USAGE_DB: createMockSessionD1(mockKV),
          SAAS_MODE: 'active',
        } as Env;
        return next();
      });
      app.route('/preferences', preferencesRoutes);
      app.onError((err, c) => {
        if (err instanceof AppError) {
          return c.json(err.toJSON(), err.statusCode as ContentfulStatusCode);
        }
        return c.json({ error: 'Unexpected error' }, 500);
      });

      const res = await app.request('/preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionMode: 'advanced' }),
      });

      expect(res.status).toBe(400);
      const body = await res.json() as { code?: string; message?: string };
      expect(body.code).toBe('VALIDATION_ERROR');

      // AC2 guarantee: KV must NOT contain the rejected sessionMode.
      const stored = await mockKV.get('user-prefs:codeflare-test-user', 'json') as { sessionMode?: string } | null;
      expect(stored?.sessionMode).toBeUndefined();
    });

    it('returns 400 for invalid sessionMode "expert"', async () => {
      const app = createTestApp();

      const res = await app.request('/preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionMode: 'expert' }),
      });

      expect(res.status).toBe(400);
      const body = await res.json() as { code?: string };
      expect(body.code).toBe('VALIDATION_ERROR');
    });

    it('returns 400 for invalid sessionMode 123', async () => {
      const app = createTestApp();

      const res = await app.request('/preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionMode: 123 }),
      });

      expect(res.status).toBe(400);
      const body = await res.json() as { code?: string };
      expect(body.code).toBe('VALIDATION_ERROR');
    });

    it('returns 400 for sessionMode null', async () => {
      const app = createTestApp();

      const res = await app.request('/preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionMode: null }),
      });

      expect(res.status).toBe(400);
      const body = await res.json() as { code?: string };
      expect(body.code).toBe('VALIDATION_ERROR');
    });
  });

  // REQ-SESSION-014 (strict schema validation: malformed JSON or unknown keys return VALIDATION_ERROR)
  describe('malformed JSON and unknown fields', () => {
    it('PATCH with malformed JSON body returns 400', async () => {
      const app = createTestApp();

      const res = await app.request('/preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: '{not valid json',
      });

      expect(res.status).toBe(400);
      const body = await res.json() as { code?: string };
      expect(body.code).toBe('VALIDATION_ERROR');
    });

    it('PATCH with empty {} is a 200 no-op merge', async () => {
      mockKV._set('user-prefs:codeflare-test-user', {
        lastAgentType: 'antigravity',
      });
      const app = createTestApp();

      const res = await app.request('/preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });

      expect(res.status).toBe(200);
      const body = await res.json() as { lastAgentType?: string };
      expect(body.lastAgentType).toBe('antigravity');
    });

    it('PATCH with unknown fields returns 400 (strict schema)', async () => {
      const app = createTestApp();

      const res = await app.request('/preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ unknownField: true }),
      });

      expect(res.status).toBe(400);
      const body = await res.json() as { code?: string };
      expect(body.code).toBe('VALIDATION_ERROR');
    });
  });

  // ---------------------------------------------------------------------------
  // Preseed reconciliation on sessionMode change
  // ---------------------------------------------------------------------------
  // REQ-MEM-011 AC3-AC4 (mode change triggers reconcileAgentConfigs to seed/delete mode-appropriate preseed files)
  describe('preseed reconciliation on sessionMode change / REQ-AGENT-016 (advanced-mode preseed reconciliation)', () => {
    it.each([
      { subscribedMode: 'default', modes: ['default', 'advanced'], status: 200, savedMode: 'advanced' },
      { subscribedMode: 'advanced', modes: ['default'], status: 400, savedMode: 'default' },
    ])('REQ-SUB-014 AC4: preference save uses configured modes rather than $subscribedMode metadata', async ({ subscribedMode, modes, status, savedMode }) => {
      mockKV._set('tiers:config', getDefaultTiers().map(tier => tier.id === 'advanced'
        ? { ...tier, sessionModes: modes } : tier));
      mockKV._set('user-prefs:codeflare-test-user', { sessionMode: 'default', sleepAfter: '8h' });
      const { authMiddleware } = await import('../../middleware/auth');
      vi.mocked(authMiddleware).mockImplementationOnce(async (c: any, next: any) => {
        c.set('user', { email: 'test@example.com', authenticated: true, role: 'user',
          subscriptionTier: 'advanced', billingStatus: 'active', subscribedMode });
        c.set('bucketName', 'codeflare-test-user');
        return next();
      });
      const response = await createTestApp({ SAAS_MODE: 'active' }).request('/preferences', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionMode: 'advanced' }),
      });
      expect(response.status).toBe(status);
      expect(await mockKV.get('user-prefs:codeflare-test-user', 'json')).toMatchObject({ sessionMode: savedMode, sleepAfter: '8h' });
      if (status === 400) expect(await response.json()).toMatchObject({ code: 'VALIDATION_ERROR' });
      else expect(await response.json()).toMatchObject({ sessionMode: 'advanced', sleepAfter: '8h' });
    });

    it('REQ-SEC-015 AC4: saves advanced mode only for current active billing despite a legacy paid mode', async () => {
      const app = createTestApp({ SAAS_MODE: 'active' });
      const prefsKey = 'user-prefs:codeflare-test-user';
      mockKV._set(prefsKey, { sessionMode: 'default', workspaceSyncEnabled: true });
      const { authMiddleware } = await import('../../middleware/auth');
      vi.mocked(authMiddleware).mockImplementationOnce(async (c: any, next: any) => {
        c.set('user', { email: 'test@example.com', authenticated: true, role: 'user',
          subscriptionTier: 'advanced', subscribedMode: 'advanced', billingStatus: 'canceled' });
        c.set('bucketName', 'codeflare-test-user');
        return next();
      });
      const canceled = await app.request('/preferences', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionMode: 'advanced' }),
      });
      expect(canceled.status).toBe(400);
      expect(await canceled.json()).toMatchObject({ code: 'VALIDATION_ERROR' });
      expect(await mockKV.get(prefsKey, 'json')).toEqual({ sessionMode: 'default', workspaceSyncEnabled: true });

      vi.mocked(authMiddleware).mockImplementationOnce(async (c: any, next: any) => {
        c.set('user', { email: 'test@example.com', authenticated: true, role: 'user',
          subscriptionTier: 'advanced', subscribedMode: 'advanced', billingStatus: 'active' });
        c.set('bucketName', 'codeflare-test-user');
        return next();
      });
      const active = await app.request('/preferences', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionMode: 'advanced' }),
      });
      expect(active.status).toBe(200);
      expect(await active.json()).toMatchObject({ sessionMode: 'advanced', workspaceSyncEnabled: true });
      expect(await mockKV.get(prefsKey, 'json')).toMatchObject({ sessionMode: 'advanced', workspaceSyncEnabled: true });
    });

    it('calls reconcileAgentConfigs when sessionMode changes from default to advanced', async () => {
      const app = createTestApp();
      const prefsKey = 'user-prefs:codeflare-test-user';
      await mockKV.put(prefsKey, JSON.stringify({ sessionMode: 'default' }));

      const res = await app.request('/preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionMode: 'advanced' }),
      });

      expect(res.status).toBe(200);
      expect(mockReconcileAgentConfigs).toHaveBeenCalledWith(
        expect.anything(),
        'codeflare-test-user',
        'https://r2.test',
        'advanced',
        expect.objectContaining({
          overwrite: true,
          cleanup: true,
          contextModeEnabled: false,
          r2SseDisabled: false,
          projectionIdentity: 'v1:claude-code,codex,copilot,antigravity,opencode,pi',
        }),
      );
    });

    it('calls reconcileAgentConfigs when sessionMode changes from advanced to default', async () => {
      const app = createTestApp();
      const prefsKey = 'user-prefs:codeflare-test-user';
      await mockKV.put(prefsKey, JSON.stringify({ sessionMode: 'advanced' }));

      // Mock auth to simulate a user who paid for Pro (so the guard at line 64 passes)
      const { authMiddleware } = await import('../../middleware/auth');
      vi.mocked(authMiddleware).mockImplementationOnce(async (c: any, next: any) => {
        c.set('user', { email: 'test@example.com', authenticated: true, role: 'user', subscribedMode: 'advanced' });
        c.set('bucketName', 'codeflare-test-user');
        return next();
      });

      const res = await app.request('/preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionMode: 'default' }),
      });

      expect(res.status).toBe(200);
      expect(mockReconcileAgentConfigs).toHaveBeenCalledWith(
        expect.anything(),
        'codeflare-test-user',
        'https://r2.test',
        'default',
        expect.objectContaining({
          overwrite: true,
          cleanup: true,
          contextModeEnabled: false,
          r2SseDisabled: false,
          projectionIdentity: 'v1:claude-code,codex,copilot,antigravity,opencode,pi',
        }),
      );
    });

    it('does NOT call reconcileAgentConfigs when sessionMode stays the same', async () => {
      const app = createTestApp();
      const prefsKey = 'user-prefs:codeflare-test-user';
      await mockKV.put(prefsKey, JSON.stringify({ sessionMode: 'advanced' }));

      const { authMiddleware } = await import('../../middleware/auth');
      vi.mocked(authMiddleware).mockImplementationOnce(async (c: any, next: any) => {
        c.set('user', { email: 'test@example.com', authenticated: true, role: 'user', subscribedMode: 'advanced' });
        c.set('bucketName', 'codeflare-test-user');
        return next();
      });

      const res = await app.request('/preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionMode: 'advanced' }),
      });

      expect(res.status).toBe(200);
      expect(mockReconcileAgentConfigs).not.toHaveBeenCalled();
    });

    it('does NOT call reconcileAgentConfigs when PATCH has no sessionMode field', async () => {
      const app = createTestApp();

      const res = await app.request('/preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspaceSyncEnabled: true }),
      });

      expect(res.status).toBe(200);
      expect(mockReconcileAgentConfigs).not.toHaveBeenCalled();
    });

    it('reconcileAgentConfigs failure does not break the preferences response', async () => {
      const app = createTestApp();
      const prefsKey = 'user-prefs:codeflare-test-user';
      await mockKV.put(prefsKey, JSON.stringify({ sessionMode: 'default' }));
      mockReconcileAgentConfigs.mockRejectedValueOnce(new Error('R2 timeout'));

      const res = await app.request('/preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionMode: 'advanced' }),
      });

      expect(res.status).toBe(200);
      const body = await res.json() as { sessionMode?: string };
      expect(body.sessionMode).toBe('advanced');
    });
  });

  // REQ-SESSION-016 AC1 (PATCH /api/preferences accepts userTimezone, validates IANA, max 64 chars; invalid returns ValidationError)
  describe('userTimezone (REQ-SESSION-016 AC1)', () => {
    it('REQ-SESSION-016 AC1: rejects over-64-character timezone without changing saved preferences', async () => {
      const saved = JSON.stringify({ userTimezone: 'Europe/Zurich', sleepAfter: '1h' });
      await mockKV.put('user-prefs:codeflare-test-user', saved);
      const response = await createTestApp().request('/preferences', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userTimezone: `Europe/${'a'.repeat(58)}` }),
      });
      expect(response.status).toBe(400);
      const body = await response.json();
      // Length is the intended boundary, independent from IANA-name validity.
      expect(JSON.stringify(body)).toMatch(/64/);
      expect(await mockKV.get('user-prefs:codeflare-test-user')).toBe(saved);
    });

    it('REQ-SESSION-016 AC4: saving a timezone for a running session does not contact its container', async () => {
      mockKV._set('session:codeflare-test-user:running01', { id: 'running01', userId: 'codeflare-test-user', status: 'running' });
      mockKV._set('user-prefs:codeflare-test-user', { userTimezone: 'UTC' });
      const accesses: string[] = [];
      const { getContainer } = await import('@cloudflare/containers');
      const original = vi.mocked(getContainer).getMockImplementation()!;
      vi.mocked(getContainer).mockImplementation(() => {
        accesses.push('getContainer');
        throw new Error('Timezone preference must not contact a live container');
      });
      const namespace = new Proxy({}, { get(_target, property) {
        accesses.push(`CONTAINER.${String(property)}`);
        throw new Error('Timezone preference must not contact a live container');
      } }) as Env['CONTAINER'];
      try {
        const response = await createTestApp({ CONTAINER: namespace }).request('/preferences', {
          method: 'PATCH', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ userTimezone: 'Europe/Zurich' }),
        });
        expect(response.status).toBe(200);
        expect(await mockKV.get('user-prefs:codeflare-test-user', 'json')).toMatchObject({ userTimezone: 'Europe/Zurich' });
        expect(await mockKV.get('session:codeflare-test-user:running01', 'json')).toMatchObject({ status: 'running' });
        expect(accesses).toEqual([]);
      } finally { vi.mocked(getContainer).mockImplementation(original); }
    });

    it('accepts a valid IANA timezone and persists it', async () => {
      const app = createTestApp();
      const res = await app.request('/preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userTimezone: 'Europe/Zurich' }),
      });
      expect(res.status).toBe(200);
      const body = await res.json() as { userTimezone?: string };
      expect(body.userTimezone).toBe('Europe/Zurich');
    });

    it('accepts UTC as a special-case valid timezone', async () => {
      const app = createTestApp();
      const res = await app.request('/preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userTimezone: 'UTC' }),
      });
      expect(res.status).toBe(200);
    });

    it('rejects a syntactically valid but non-existent IANA tz', async () => {
      const app = createTestApp();
      const res = await app.request('/preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userTimezone: 'Mars/Olympus' }),
      });
      expect(res.status).toBe(400);
    });

    it('rejects an empty string timezone', async () => {
      const app = createTestApp();
      const res = await app.request('/preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userTimezone: '' }),
      });
      expect(res.status).toBe(400);
    });
  });

  // REQ-STOR-022: the no-hot-mutation gate applies only while curation is active or a
  // prior curated state must converge; unconfigured baked behavior stays byte-identical.
  describe('PATCH /preferences managed-environment gating / REQ-STOR-022', () => {
    it('REQ-STOR-023 + REQ-STOR-035: journals and publishes the selected managed projection identity', async () => {
      managedReleaseState.active = {
        digest: 'd'.repeat(64),
        compressed: new Uint8Array(),
        release: { sequence: 9 },
      };
      mockKV._set('user-prefs:codeflare-test-user', { sessionMode: 'default' });
      mockReconcileAgentConfigs.mockImplementationOnce(async (...args: any[]) => {
        expect(args[4]).toEqual(expect.objectContaining({ projectionIdentity: 'v1:pi' }));
        expect(await mockKV.get('user-prefs:codeflare-test-user', 'json')).toMatchObject({
          managedEnvironmentReconciliation: {
            targets: [{ digest: 'd'.repeat(64), sequence: 9, mode: 'advanced', projectionIdentity: 'v1:pi' }],
          },
        });
        return { written: [], skipped: [], deleted: [], warnings: [] };
      });

      const res = await createTestApp({ CODING_AGENTS: ' pi,pi ' }).request('/preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionMode: 'advanced' }),
      });

      expect(res.status).toBe(200);
      expect(await mockKV.get('user-prefs:codeflare-test-user', 'json')).toMatchObject({
        managedEnvironmentApplied: { digest: 'd'.repeat(64), projectionIdentity: 'v1:pi' },
      });
    });

    it.each(['release', 'projection', 'mode', 'policy', 'encryption', 'migration', 'owner', 'pending'] as const)(
      'REQ-STOR-035 AC7: mode-change %s drift refuses publication and preserves recovery', async drift => {
        managedReleaseState.active = { digest: 'd'.repeat(64), compressed: new Uint8Array(), release: { sequence: 9 } };
        mockKV._set('user-prefs:codeflare-test-user', { sessionMode: 'default' });
        mockReconcileAgentConfigs.mockImplementationOnce(async (...args: any[]) => {
          if (drift === 'release') managedReleaseState.active = { ...managedReleaseState.active, digest: 'e'.repeat(64) };
          if (drift === 'projection') args[0].CODING_AGENTS = 'pi';
          if (drift === 'policy') vi.mocked((await import('../../lib/managed-release-active')).getActiveManagedRelease).mockResolvedValueOnce({
            digest: 'd'.repeat(64), pointer: { sequence: 9 }, resourcePolicy: 'exclusive',
          } as any);
          if (drift === 'encryption' || drift === 'migration') mockKV._set('r2-regime:codeflare-test-user', {
            status: drift === 'migration' ? 'migrating' : 'ready', regime: drift === 'encryption' ? 'plain' : 'sse-c', generation: 1,
          });
          if (drift === 'owner') mockKV._set('session:codeflare-test-user:race-session', { id: 'race-session', status: 'running', lifecycleGeneration: 1 });
          if (drift === 'mode' || drift === 'pending') {
            const current = await mockKV.get('user-prefs:codeflare-test-user', 'json') as any;
            mockKV._set('user-prefs:codeflare-test-user', { ...current, ...(drift === 'mode' ? { sessionMode: 'default' } : {
              managedEnvironmentReconciliation: { targets: [] },
            }) });
          }
          return { written: [], skipped: [], deleted: [], warnings: [] };
        });
        const res = await createTestApp().request('/preferences', { method: 'PATCH',
          headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionMode: 'advanced' }) });
        expect(res.status).not.toBe(200);
        const stored = await mockKV.get('user-prefs:codeflare-test-user', 'json') as any;
        expect(stored.managedEnvironmentApplied).toBeUndefined();
        if (drift !== 'pending') expect(stored.managedEnvironmentReconciliation.targets).toEqual([
          { digest: 'd'.repeat(64), sequence: 9, mode: 'advanced', projectionIdentity: 'v1:claude-code,codex,copilot,antigravity,opencode,pi' },
        ]);
      });

    it('REQ-STOR-033: baked mode reconciliation stamps selection identity beside the content hash', async () => {
      mockKV._set('user-prefs:codeflare-test-user', { sessionMode: 'default' });

      const res = await createTestApp({ CODING_AGENTS: 'pi' }).request('/preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionMode: 'advanced' }),
      });

      expect(res.status).toBe(200);
      expect(await mockKV.get('user-prefs:codeflare-test-user', 'json')).toMatchObject({
        sessionMode: 'advanced',
        lastPreseedHash: expect.any(String),
        lastPreseedProjectionIdentity: 'v1:pi',
      });
    });

    it('REQ-STOR-022: a running session does not block a sessionMode change on an unconfigured deployment', async () => {
      mockKV._set('session:codeflare-test-user:abc', { status: 'running' }, { s: 'r' });
      const app = createTestApp();

      const res = await app.request('/preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionMode: 'advanced' }),
      });

      expect(res.status).toBe(200);
      const stored = await mockKV.get('user-prefs:codeflare-test-user', 'json') as { sessionMode?: string };
      expect(stored.sessionMode).toBe('advanced');
    });

    it('REQ-STOR-022: a running session still blocks a sessionMode change once a managed release is applied', async () => {
      mockKV._set('user-prefs:codeflare-test-user', {
        sessionMode: 'default',
        managedEnvironmentApplied: { digest: 'a'.repeat(64), managedExtensionsDigest: 'c'.repeat(64), sequence: 1, mode: 'default', appliedAt: '2026-08-19T00:00:00.000Z' },
      });
      mockKV._set('session:codeflare-test-user:abc', { status: 'running' }, { s: 'r' });
      const app = createTestApp();

      const res = await app.request('/preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionMode: 'advanced' }),
      });

      expect(res.status).toBe(409);
    });

    it('allows a managed mode change when stale running metadata points to persisted stopped state', async () => {
      managedReleaseState.cachedByDigest.set('a'.repeat(64), {
        compressed: new Uint8Array(),
        release: { sequence: 1 },
      });
      mockKV._set('user-prefs:codeflare-test-user', {
        sessionMode: 'default',
        managedEnvironmentApplied: { digest: 'a'.repeat(64), managedExtensionsDigest: 'c'.repeat(64), sequence: 1, mode: 'default', appliedAt: '2026-08-19T00:00:00.000Z' },
      });
      mockKV._set('session:codeflare-test-user:stale12345678', { status: 'stopped' }, { s: 'r' });
      containerState.status = 'stopped';
      const app = createTestApp();

      const res = await app.request('/preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionMode: 'advanced' }),
      });

      expect(res.status).toBe(200);
      const stored = await mockKV.get('user-prefs:codeflare-test-user', 'json') as { sessionMode?: string };
      expect(stored.sessionMode).toBe('advanced');
    });

    it('REQ-STOR-035 AC3: mode-change disable repairs interrupted targets before clearing state', async () => {
      managedReleaseState.cachedByDigest.set('a'.repeat(64), {
        compressed: new Uint8Array(),
        release: { sequence: 1 },
      });
      managedReleaseState.cachedByDigest.set('b'.repeat(64), {
        compressed: new Uint8Array(),
        release: { sequence: 2 },
      });
      mockKV._set('user-prefs:codeflare-test-user', {
        sessionMode: 'default',
        managedEnvironmentApplied: {
          digest: 'a'.repeat(64), managedExtensionsDigest: 'c'.repeat(64), sequence: 1,
          mode: 'default', appliedAt: '2026-08-19T00:00:00.000Z',
        },
        managedEnvironmentReconciliation: {
          targets: [{ digest: 'b'.repeat(64), sequence: 2, mode: 'default' }],
        },
      });
      const app = createTestApp();

      const res = await app.request('/preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionMode: 'advanced' }),
      });

      expect(res.status).toBe(200);
      expect(mockReconcileAgentConfigs).toHaveBeenCalledWith(
        expect.anything(), 'codeflare-test-user', 'https://r2.test', 'advanced',
        expect.objectContaining({
          managedRelease: null,
          interruptedManagedReleases: [expect.objectContaining({ digest: 'b'.repeat(64), mode: 'default' })],
        }),
      );
      const stored = await mockKV.get('user-prefs:codeflare-test-user', 'json') as any;
      expect(stored.managedEnvironmentApplied).toBeUndefined();
      expect(stored.managedEnvironmentReconciliation).toBeUndefined();
    });

    it('REQ-STOR-035 AC2: unavailable interrupted history rejects a mode change and preserves pending state', async () => {
      const pending = {
        targets: [{ digest: 'b'.repeat(64), sequence: 2, mode: 'default' as const }],
      };
      mockKV._set('user-prefs:codeflare-test-user', {
        sessionMode: 'default',
        managedEnvironmentReconciliation: pending,
      });
      const app = createTestApp();

      const res = await app.request('/preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionMode: 'advanced' }),
      });

      expect(res.status).toBe(500);
      expect(await mockKV.get('user-prefs:codeflare-test-user', 'json')).toEqual({
        sessionMode: 'default',
        managedEnvironmentReconciliation: pending,
      });
    });

    it('REQ-STOR-035 AC1/AC2: a failed managed mode change records and retains its active target', async () => {
      managedReleaseState.active = {
        digest: 'd'.repeat(64),
        compressed: new Uint8Array(),
        release: { sequence: 9 },
      };
      managedReleaseState.cachedByDigest.set('a'.repeat(64), {
        compressed: new Uint8Array(),
        release: { sequence: 8 },
      });
      mockKV._set('user-prefs:codeflare-test-user', {
        sessionMode: 'default',
        managedEnvironmentApplied: {
          digest: 'a'.repeat(64), managedExtensionsDigest: 'c'.repeat(64), sequence: 8,
          mode: 'default', appliedAt: '2026-08-19T00:00:00.000Z',
        },
      });
      mockReconcileAgentConfigs.mockRejectedValueOnce(new Error('partial write'));
      const app = createTestApp();

      const res = await app.request('/preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionMode: 'advanced' }),
      });

      expect(res.status).toBe(500);
      expect(await mockKV.get('user-prefs:codeflare-test-user', 'json')).toMatchObject({
        sessionMode: 'default',
        managedEnvironmentApplied: { digest: 'a'.repeat(64) },
        managedEnvironmentReconciliation: {
          targets: [{ digest: 'd'.repeat(64), sequence: 9, mode: 'advanced' }],
        },
      });
    });

    it('REQ-MEM-011 AC5: target journaling preserves concurrent preference changes', async () => {
      managedReleaseState.active = {
        digest: 'd'.repeat(64),
        compressed: new Uint8Array(),
        release: { sequence: 9 },
      };
      managedReleaseState.cachedByDigest.set('a'.repeat(64), {
        compressed: new Uint8Array(),
        release: { sequence: 8 },
      });
      mockKV._set('user-prefs:codeflare-test-user', {
        sessionMode: 'default',
        managedEnvironmentApplied: {
          digest: 'a'.repeat(64), managedExtensionsDigest: 'c'.repeat(64), sequence: 8,
          mode: 'default', appliedAt: '2026-08-19T00:00:00.000Z',
        },
      });
      let releaseLookupStarted!: () => void;
      const lookupStarted = new Promise<void>((resolve) => { releaseLookupStarted = resolve; });
      let releaseLookupContinue!: () => void;
      const lookupContinue = new Promise<void>((resolve) => { releaseLookupContinue = resolve; });
      const { getActiveVerifiedManagedRelease } = await import('../../lib/managed-release-active');
      vi.mocked(getActiveVerifiedManagedRelease).mockImplementationOnce(async () => {
        releaseLookupStarted();
        await lookupContinue;
        return managedReleaseState.active;
      });
      const app = createTestApp();

      const response = app.request('/preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionMode: 'advanced' }),
      });
      await lookupStarted;
      const concurrent = await mockKV.get('user-prefs:codeflare-test-user', 'json') as Record<string, unknown>;
      await mockKV.put('user-prefs:codeflare-test-user', JSON.stringify({ ...concurrent, herdrEnabled: true }));
      releaseLookupContinue();

      expect((await response).status).toBe(200);
      expect(await mockKV.get('user-prefs:codeflare-test-user', 'json')).toMatchObject({
        sessionMode: 'advanced',
        herdrEnabled: true,
        managedEnvironmentApplied: { digest: 'd'.repeat(64) },
      });
    });

    it('REQ-MEM-011 AC5: preserves a preference update during applied digest preparation', async () => {
      managedReleaseState.active = {
        digest: 'd'.repeat(64),
        compressed: new Uint8Array(),
        release: { sequence: 9 },
      };
      managedReleaseState.cachedByDigest.set('a'.repeat(64), {
        compressed: new Uint8Array(),
        release: { sequence: 8 },
      });
      mockKV._set('user-prefs:codeflare-test-user', {
        sessionMode: 'default',
        managedEnvironmentApplied: {
          digest: 'a'.repeat(64), managedExtensionsDigest: 'c'.repeat(64), sequence: 8,
          mode: 'default', appliedAt: '2026-08-19T00:00:00.000Z',
        },
      });
      let digestStarted!: () => void;
      const digestIsRunning = new Promise<void>((resolve) => { digestStarted = resolve; });
      let finishDigest!: (digest: string) => void;
      mockManagedExtensionsDocumentDigest.mockImplementationOnce(() => new Promise<string>((resolve) => {
        finishDigest = resolve;
        digestStarted();
      }));
      const app = createTestApp();

      const response = app.request('/preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionMode: 'advanced' }),
      });
      await digestIsRunning;
      const concurrent = await mockKV.get('user-prefs:codeflare-test-user', 'json') as Record<string, unknown>;
      await mockKV.put('user-prefs:codeflare-test-user', JSON.stringify({ ...concurrent, herdrEnabled: true }));
      finishDigest('e'.repeat(64));

      expect((await response).status).toBe(200);
      expect(await mockKV.get('user-prefs:codeflare-test-user', 'json')).toMatchObject({
        sessionMode: 'advanced',
        herdrEnabled: true,
        managedEnvironmentApplied: { digest: 'd'.repeat(64), managedExtensionsDigest: 'e'.repeat(64) },
      });
    });

    it('REQ-MEM-011 AC6: final publication snapshot rejects a concurrent mode change', async () => {
      managedReleaseState.active = {
        digest: 'd'.repeat(64),
        compressed: new Uint8Array(),
        release: { sequence: 9 },
      };
      managedReleaseState.cachedByDigest.set('a'.repeat(64), {
        compressed: new Uint8Array(),
        release: { sequence: 8 },
      });
      mockKV._set('user-prefs:codeflare-test-user', {
        sessionMode: 'default',
        managedEnvironmentApplied: {
          digest: 'a'.repeat(64), managedExtensionsDigest: 'c'.repeat(64), sequence: 8,
          mode: 'default', appliedAt: '2026-08-19T00:00:00.000Z',
        },
      });
      let digestStarted!: () => void;
      const digestIsRunning = new Promise<void>((resolve) => { digestStarted = resolve; });
      let finishDigest!: (digest: string) => void;
      mockManagedExtensionsDocumentDigest.mockImplementationOnce(() => new Promise<string>((resolve) => {
        finishDigest = resolve;
        digestStarted();
      }));
      const app = createTestApp();

      const response = app.request('/preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionMode: 'advanced' }),
      });
      await digestIsRunning;
      const concurrent = await mockKV.get('user-prefs:codeflare-test-user', 'json') as Record<string, unknown>;
      await mockKV.put('user-prefs:codeflare-test-user', JSON.stringify({ ...concurrent, sessionMode: 'default' }));
      finishDigest('e'.repeat(64));

      expect((await response).status).toBe(500);
      expect(mockReconcileAgentConfigs).toHaveBeenCalledTimes(1);
      expect(await mockKV.get('user-prefs:codeflare-test-user', 'json')).toMatchObject({
        sessionMode: 'default',
        managedEnvironmentApplied: { digest: 'a'.repeat(64), mode: 'default' },
        managedEnvironmentReconciliation: {
          targets: [{ digest: 'd'.repeat(64), sequence: 9, mode: 'advanced' }],
        },
      });
    });

    it('REQ-MEM-011 AC6: aborts stale reconciliation without reverting a concurrent mode update', async () => {
      managedReleaseState.active = {
        digest: 'd'.repeat(64),
        compressed: new Uint8Array(),
        release: { sequence: 9 },
      };
      managedReleaseState.cachedByDigest.set('a'.repeat(64), {
        compressed: new Uint8Array(),
        release: { sequence: 8 },
      });
      mockKV._set('user-prefs:codeflare-test-user', {
        sessionMode: 'default',
        managedEnvironmentApplied: {
          digest: 'a'.repeat(64), managedExtensionsDigest: 'c'.repeat(64), sequence: 8,
          mode: 'default', appliedAt: '2026-08-19T00:00:00.000Z',
        },
      });
      let firstLookupStarted!: () => void;
      const lookupStarted = new Promise<void>((resolve) => { firstLookupStarted = resolve; });
      let continueFirstLookup!: () => void;
      const lookupContinue = new Promise<void>((resolve) => { continueFirstLookup = resolve; });
      const { getActiveVerifiedManagedRelease } = await import('../../lib/managed-release-active');
      vi.mocked(getActiveVerifiedManagedRelease).mockImplementationOnce(async () => {
        firstLookupStarted();
        await lookupContinue;
        return managedReleaseState.active;
      });
      const app = createTestApp();

      const firstResponse = app.request('/preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionMode: 'advanced' }),
      });
      await lookupStarted;
      const secondResponse = await app.request('/preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionMode: 'default' }),
      });
      expect(secondResponse.status).toBe(200);
      continueFirstLookup();

      expect((await firstResponse).status).toBe(500);
      expect(mockReconcileAgentConfigs).toHaveBeenCalledTimes(1);
      expect(await mockKV.get('user-prefs:codeflare-test-user', 'json')).toMatchObject({
        sessionMode: 'default',
        managedEnvironmentApplied: { digest: 'd'.repeat(64), mode: 'default' },
      });
    });

    it('REQ-STOR-024: a failed managed reconciliation is reported instead of returning success', async () => {
      mockKV._set('user-prefs:codeflare-test-user', {
        sessionMode: 'default',
        managedEnvironmentApplied: { digest: 'b'.repeat(64), managedExtensionsDigest: 'c'.repeat(64), sequence: 2, mode: 'default', appliedAt: '2026-08-19T00:00:00.000Z' },
      });
      const app = createTestApp();

      const res = await app.request('/preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionMode: 'advanced' }),
      });

      expect(res.status).toBe(500);
      const stored = await mockKV.get('user-prefs:codeflare-test-user', 'json') as { sessionMode?: string; managedEnvironmentApplied?: unknown };
      // The pre-request document is restored, so a retry re-enters reconciliation instead
      // of short-circuiting on its own half-applied mode.
      expect(stored.sessionMode).toBe('default');
      expect(stored.managedEnvironmentApplied).toEqual({ digest: 'b'.repeat(64), managedExtensionsDigest: 'c'.repeat(64), sequence: 2, mode: 'default', appliedAt: '2026-08-19T00:00:00.000Z' });
    });
  });
});

