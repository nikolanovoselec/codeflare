/**
 * REQ-ENTERPRISE-002: GET /api/user exposes the enterpriseMode flag.
 *
 * The response carries an additive boolean `enterpriseMode` derived from
 * isEnterpriseMode(env). It is true only when ENTERPRISE_MODE=active and false
 * otherwise; when false the rest of the payload is byte-identical to today.
 *
 * AC1. enterpriseMode === true when ENTERPRISE_MODE=active.
 * AC2. flag-off regression: enterpriseMode === false when ENTERPRISE_MODE unset,
 *      and the rest of the payload is unchanged.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import userProfileRoutes from '../../routes/user-profile';
import type { Env } from '../../types';
import { Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { AppError } from '../../lib/error-types';
import { AuthVariables } from '../../middleware/auth';
import { createMockKV } from '../helpers/mock-kv';

const mockAuthenticateRequest = vi.hoisted(() => vi.fn());
const mockRequireOperatorHumanContext = vi.hoisted(() => vi.fn());
const mockHasOperatorManagementEligibility = vi.hoisted(() => vi.fn());
const mockGetOrCreateScopedR2Token = vi.hoisted(() => vi.fn());

vi.mock('../../lib/access', () => ({
  authenticateRequest: mockAuthenticateRequest,
  requireOperatorHumanContext: mockRequireOperatorHumanContext,
  operatorRights: () => ({ sharedUse: true, use: false, createPrivate: false, schedule: false,
    manageShared: mockHasOperatorManagementEligibility() }),
}));
vi.mock('../../lib/r2-admin', () => ({ getOrCreateScopedR2Token: mockGetOrCreateScopedR2Token }));

describe('GET /api/user enterpriseMode flag / REQ-ENTERPRISE-002', () => {
  let mockKV: ReturnType<typeof createMockKV>;

  beforeEach(() => {
    mockKV = createMockKV();
    vi.clearAllMocks();
    mockAuthenticateRequest.mockResolvedValue({
      user: { email: 'test@example.com', authenticated: true, role: 'user' },
      bucketName: 'codeflare-abc123',
    });
  });

  function createApp(envOverrides: Partial<Env> = {}) {
    const app = new Hono<{ Bindings: Env; Variables: AuthVariables }>();
    app.onError((err, c) => {
      if (err instanceof AppError) return c.json(err.toJSON(), err.statusCode as ContentfulStatusCode);
      return c.json({ error: err.message }, 500);
    });
    app.use('*', async (c, next) => {
      c.env = { KV: mockKV as unknown as KVNamespace, ...envOverrides } as unknown as Env;
      return next();
    });
    app.route('/user', userProfileRoutes);
    return app;
  }

  // ── AC1: flag on ──
  it('AC1: enterpriseMode is true when ENTERPRISE_MODE=active', async () => {
    const app = createApp({ ENTERPRISE_MODE: 'active' });
    const res = await app.request('/user');
    expect(res.status).toBe(200);
    const body = await res.json() as { enterpriseMode: boolean };
    expect(body.enterpriseMode).toBe(true);
  });

  // ── AC2: flag-off regression ──
  it('flag-off: enterpriseMode is false when ENTERPRISE_MODE is unset', async () => {
    const app = createApp();
    const res = await app.request('/user');
    expect(res.status).toBe(200);
    const body = await res.json() as { enterpriseMode: boolean };
    expect(body.enterpriseMode).toBe(false);
  });

  it("flag-off: enterpriseMode is false for non-'active' values", async () => {
    const app = createApp({ ENTERPRISE_MODE: 'true' });
    const res = await app.request('/user');
    expect(res.status).toBe(200);
    const body = await res.json() as { enterpriseMode: boolean };
    expect(body.enterpriseMode).toBe(false);
  });

  it('flag-off: the rest of the payload is unchanged (additive field only)', async () => {
    mockKV._set('user:test@example.com', { onboardingComplete: true, subscribedMode: 'default' });
    const app = createApp();
    const res = await app.request('/user');
    expect(res.status).toBe(200);
    const body = await res.json() as Record<string, unknown>;
    // Every pre-existing field is present and unchanged; enterpriseMode is the
    // only addition and is false on the off path.
    // c.json strips undefined fields, so accessTier/subscriptionTier (both
    // undefined for this user) do not appear as keys.
    expect(body).toEqual({
      email: 'test@example.com',
      authenticated: true,
      role: 'user',
      bucketName: 'codeflare-abc123',
      workerName: 'codeflare',
      onboardingActive: false,
      saasMode: false,
      onboardingComplete: true,
      // subscriptionTier is undefined ⇒ not 'pending'/'blocked' ⇒ hasSubscribed true
      hasSubscribed: true,
      subscribedMode: 'default',
      enterpriseMode: false,
      operatorManagementEligible: false,
      // View-only storage: non-enterprise default is OFF (no KV read).
      downloadsDisabled: false,
      // REQ-ENTERPRISE-003: non-enterprise delivers the full agent enum.
      allowedAgents: ['claude-code', 'codex', 'copilot', 'antigravity', 'opencode', 'pi', 'bash'],
    });
  });

  it('projects live global Operator Management eligibility without exposing grants', async () => {
    mockRequireOperatorHumanContext.mockResolvedValue({ human: { email: 'test@example.com', groups: ['operators'] } });
    mockHasOperatorManagementEligibility.mockReturnValue(true);
    const OPERATOR_REGISTRY = { getByName: () => ({ getManagementControls: async () => ({ revision: 1,
      managers: { users: [], groups: [{ issuer: 'https://issuer.example', id: 'operators' }] },
      ceiling: { capabilities: [], resourceProfileIds: [] } }) }) } as unknown as Env['OPERATOR_REGISTRY'];
    const app = createApp({ ENTERPRISE_MODE: 'active', OPERATOR_REGISTRY });
    const res = await app.request('/user');
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ operatorManagementEligible: true });
  });

  it('fails Operator Management visibility closed when live group resolution fails', async () => {
    mockRequireOperatorHumanContext.mockRejectedValue(new Error('identity unavailable'));
    const OPERATOR_REGISTRY = { getByName: () => ({ getManagementControls: async () => ({ revision: 1,
      managers: { users: [], groups: [] }, ceiling: { capabilities: [], resourceProfileIds: [] } }) }) } as unknown as Env['OPERATOR_REGISTRY'];
    const app = createApp({ ENTERPRISE_MODE: 'active', OPERATOR_REGISTRY });
    const res = await app.request('/user');
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ operatorManagementEligible: false });
  });

  // ── REQ-ENTERPRISE-003: creation-selectable agent delivery ──
  it('enterprise: allowedAgents reflects the wizard-selected active agents plus bash', async () => {
    mockKV._set('setup:active_agents', ['pi']);
    const app = createApp({ ENTERPRISE_MODE: 'active' });
    const res = await app.request('/user');
    expect(res.status).toBe(200);
    const body = await res.json() as { allowedAgents: string[] };
    expect(body.allowedAgents).toEqual(['pi', 'bash']);
  });

  it('enterprise: allowedAgents falls back to the full enterprise set when nothing is stored', async () => {
    const app = createApp({ ENTERPRISE_MODE: 'active' });
    const res = await app.request('/user');
    expect(res.status).toBe(200);
    const body = await res.json() as { allowedAgents: string[] };
    expect(body.allowedAgents).toEqual(['copilot', 'pi', 'bash']);
  });

  it('REQ-AGENT-123 AC3: allowedAgents lists only build-installed agents plus bash', async () => {
    const app = createApp({ CODING_AGENTS: 'claude-code,codex,pi' });
    const res = await app.request('/user');
    expect(res.status).toBe(200);
    const body = await res.json() as { allowedAgents: string[] };
    expect(body.allowedAgents).toEqual(['claude-code', 'codex', 'pi', 'bash']);
  });

  it('flag-off: allowedAgents lists all seven agents', async () => {
    mockKV._set('setup:active_agents', ['pi']);
    const app = createApp();
    const res = await app.request('/user');
    expect(res.status).toBe(200);
    const body = await res.json() as { allowedAgents: string[] };
    expect(body.allowedAgents).toEqual(['claude-code', 'codex', 'copilot', 'antigravity', 'opencode', 'pi', 'bash']);
  });
});
