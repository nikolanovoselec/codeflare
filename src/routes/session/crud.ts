/**
 * Session CRUD routes
 * Handles GET/POST/PATCH/DELETE operations for sessions
 */
import { Hono } from 'hono';
import { z } from 'zod';
import { getContainer } from '@cloudflare/containers';
import { AgentTypeSchema, PiSurfaceSchema, resolveSessionWorkspace, resolveTerminalMode, type Env, type Session, type TerminalMode, type UserPreferences } from '../../types';
import { isPiWebEligible } from '../../container/pi-web';
import { getPreferencesKey, generateSessionId, sanitizeSessionName } from '../../lib/kv-keys';
import { D1SessionRepository, type D1Session } from '../../lib/session-repository';
import { savedTranscriptSizes } from '../../lib/saved-transcript-sizes';
import { shutdownProjection } from '../../lib/session-shutdown';
import { maybeQueueShutdown } from './shutdown';
import type { SessionStopRequest } from '../../container/container-lifecycle';
import { fencePendingBoundaryStart } from './boundary-stop';
import { AuthVariables } from '../../middleware/auth';
import { createRateLimiter } from '../../middleware/rate-limit';
import { MAX_SESSION_NAME_LENGTH, MAX_TABS } from '../../lib/constants';
import { getContainerId } from '../../lib/container-helpers';
import { createLogger } from '../../lib/logger';
import { NotFoundError, ValidationError } from '../../lib/error-types';
import { getTierConfig, getUserTier, getEffectiveTier, isEnterpriseMode } from '../../lib/subscription';
import { allowedAgents } from '../../lib/agent-allowlist';
import { isSaasModeActive } from '../../lib/onboarding';
import { parseJsonBody, validateSessionId } from '../../lib/request-helpers';
import { restoreTargets } from '../../lib/clone-targets';
import { toApiSession } from '../../lib/session-helpers';
import { TabConfigSchema } from '../../lib/schemas';
import { resolveEffectiveSessionMode } from '../../lib/session-mode';

const SubmittedTabConfig = z.array(TabConfigSchema).min(1).max(MAX_TABS);

function validateTabConfigForMode(entries: Session['tabConfig'], terminalMode: TerminalMode): void {
  if (!entries) return;
  const expectedLength = terminalMode === 'herdr' ? 1 : MAX_TABS;
  const valid = entries.length === expectedLength
    && entries.every((entry, index) => entry.id === String(index + 1));
  if (!valid) {
    throw new ValidationError(terminalMode === 'herdr'
      ? 'Herdr sessions require terminal ID 1 only'
      : `Classic sessions require terminal IDs 1 through ${MAX_TABS}`);
  }
}

const CreateSessionBody = z.object({
  name: z.string().trim().min(1, 'Session name cannot be blank').max(MAX_SESSION_NAME_LENGTH).optional(),
  agentType: AgentTypeSchema.optional(),
  surface: PiSurfaceSchema.optional(),
  tabConfig: SubmittedTabConfig.optional(),
  // REQ-GITHUB-004: optional GitHub repo to clone at container start. The repo
  // shape is owner/name; ref is an optional branch/tag. Cloning is best-effort
  // in entrypoint.sh and uses the container's existing git credential helper.
  // The ref pattern mirrors the entrypoint.sh clone allowlist so an invalid
  // branch/tag is rejected with a 400 at the boundary, not silently skipped.
  clone: z.object({ repo: z.string().regex(/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/), ref: z.string().max(255).regex(/^[A-Za-z0-9._/][A-Za-z0-9._/-]*$/).optional() }).optional(),
}).strict();

const UpdateSessionBody = z.object({
  name: z.string().trim().min(1, 'Session name cannot be blank').max(MAX_SESSION_NAME_LENGTH).optional(),
  tabConfig: SubmittedTabConfig.optional(),
}).strict();

const logger = createLogger('session-crud');

function toWorkspaceApiSession(session: Session | D1Session) {
  const normalized: Session = 'sessionId' in session ? {
    id: session.sessionId,
    name: session.name,
    userId: session.ownerKey,
    createdAt: session.createdAt,
    lastAccessedAt: session.lastAccessedAt,
    status: session.lifecycleState,
    agentType: session.agentType,
    workspace: session.workspace,
    terminalMode: session.terminalMode,
    tabConfig: session.tabConfig,
    clone: session.clone,
    clones: session.clones,
    lastStartedAt: session.lastStartedAt,
    lastActiveAt: session.lifecycleState === 'running'
      ? (session.transitionedAt && (!session.lastInputAt || session.lastInputAt < session.transitionedAt)
        ? session.transitionedAt : (session.lastInputAt ?? session.lastActiveAt))
      : session.lastActiveAt,
    editorReady: session.editorReady,
    editorReadyError: session.editorReadyError,
    metrics: { cpu: session.cpu, mem: session.memory, hdd: session.disk, syncStatus: session.syncStatus, updatedAt: session.metricsObservedAt },
  } : session;
  return {
    ...toApiSession(normalized),
    restoreRepoCount: restoreTargets(normalized.clones, normalized.clone).length,
    transcriptBytes: 'sessionId' in session ? session.transcriptBytes : undefined,
    ...('sessionId' in session ? { ...shutdownProjection(session), lifecycle: session.lifecycleState, generation: session.lifecycleGeneration, revision: session.responseRevision, unreachableDeadlineMs: session.unreachableDeadlineMs, piSurface: session.piSurface, effectivePiSurface: session.effectivePiSurface } : {}),
    workspace: resolveSessionWorkspace(normalized.workspace),
    terminalMode: resolveTerminalMode(normalized.terminalMode),
  };
}

/**
 * Rate limiter for session creation
 * Limits to 10 session creations per minute per user
 */
const sessionCreateRateLimiter = createRateLimiter({
  windowMs: 60 * 1000, // 1 minute
  maxRequests: 10,     // 10 sessions per minute
  keyPrefix: 'session-create',
});

/**
 * Rate limiter for session deletion
 * Limits to 10 session deletions per minute per user
 */
const sessionDeleteRateLimiter = createRateLimiter({
  windowMs: 60_000,
  maxRequests: 10,
  keyPrefix: 'session-delete',
});

const app = new Hono<{ Bindings: Env; Variables: AuthVariables }>();

/**
 * GET /api/sessions
 * List all sessions for the authenticated user
 */
app.get('/', async (c) => {
  const bucketName = c.get('bucketName');
  const repository = new D1SessionRepository(c.env.USAGE_DB);
  const catalog = await repository.listSessions(bucketName);
  const sizes = await savedTranscriptSizes(c.env, bucketName, catalog);
  const sessions = sizes.size ? await repository.projectSavedSizes(bucketName, catalog, sizes).catch(() => catalog) : catalog;
  const sanitizedSessions = sessions.map(toWorkspaceApiSession);
  c.header('Cache-Control', 'no-store');

  return c.json({ sessions: sanitizedSessions });
});

/**
 * POST /api/sessions
 * Create a new session
 * Rate limited to 10 requests per minute per user
 */
app.post('/', sessionCreateRateLimiter, async (c) => {
  const bucketName = c.get('bucketName');
  const body = await parseJsonBody(c, CreateSessionBody);
  const preferences = await c.env.KV.get<UserPreferences>(getPreferencesKey(bucketName), 'json');
  const effectiveSessionMode = await resolveEffectiveSessionMode(preferences, c.get('user'), c.env);
  const workspace = !body.surface && preferences?.defaultWorkspace === 'vscode' && effectiveSessionMode === 'advanced'
    ? 'vscode'
    : 'terminal';
  const terminalMode: TerminalMode = preferences?.herdrEnabled === true ? 'herdr' : 'classic';
  validateTabConfigForMode(body.tabConfig, terminalMode);

  // Enterprise deploys restrict the selectable agent set to the wizard-chosen
  // active agents (REQ-ENTERPRISE-003). Outside enterprise mode allowedAgents()
  // returns all 7, so this never rejects.
  const selectableAgents = await allowedAgents(c.env);
  if (body.agentType && !selectableAgents.includes(body.agentType)) {
    throw new ValidationError(`Agent type '${body.agentType}' is not available in this deployment`);
  }

  // An omitted agentType falls back to claude-code later in container lifecycle.
  // Stamp an explicit allowed fallback whenever that implicit default is not
  // selectable (enterprise policy or a reduced image), preventing a session
  // from targeting a CLI the image does not contain.
  const agentType = body.agentType
    ?? (!selectableAgents.includes('claude-code')
      ? (selectableAgents.find((agent) => agent !== 'bash') ?? 'bash')
      : undefined);
  const eligiblePi = isPiWebEligible({ agentType, workspace, tabConfig: body.tabConfig, terminalMode });
  if (body.surface && !eligiblePi) throw new ValidationError('Surface selection requires a Classic Pi Terminal workspace');
  const piSurface = eligiblePi ? body.surface ?? preferences?.defaultPiSurface ?? 'terminal' : undefined;

  // Storage quota check — block session start if over quota. Enterprise users
  // are unlimited (custom tier, no storage cap), so the gate is skipped entirely.
  // No-op when ENTERPRISE_MODE is unset.
  if (isSaasModeActive(c.env.SAAS_MODE) && !isEnterpriseMode(c.env)) {
    const user = c.get('user');
    const tiers = await getTierConfig(c.env.KV);
    const effectiveTier = getEffectiveTier(user.subscriptionTier, user.accessTier, user.billingStatus, user.billingPeriodEnd, c.env);
    const tier = getUserTier(effectiveTier, tiers);
    if (tier.maxStorageBytes !== null && tier.maxStorageBytes !== undefined) {
      const statsCached = await c.env.KV.get(`storage-stats:${bucketName}`, 'json') as { totalSizeBytes: number } | null;
      if (statsCached && statsCached.totalSizeBytes > tier.maxStorageBytes) {
        const usedMB = Math.round(statsCached.totalSizeBytes / 1048576);
        const limitMB = Math.round(tier.maxStorageBytes / 1048576);
        throw new ValidationError(
          `Storage quota exceeded (${usedMB} MB / ${limitMB} MB). Delete files from your storage to free up space, then try again.`
        );
      }
    }
  }

  let sessionName = body.name?.trim() || 'Terminal';
  sessionName = sanitizeSessionName(sessionName);

  const sessionId = generateSessionId();
  const now = new Date().toISOString();

  const session = await new D1SessionRepository(c.env.USAGE_DB).create({
    ownerKey: bucketName,
    sessionId,
    name: sessionName,
    createdAt: now,
    lastAccessedAt: now,
    ...(agentType && { agentType }),
    workspace,
    terminalMode,
    ...(piSurface && { piSurface }),
    ...(body.tabConfig && { tabConfig: body.tabConfig }),
    ...(body.clone && { clone: body.clone }),
  });

  // Omit userId from API response
  return c.json({ session: toWorkspaceApiSession(session) }, 201);
});

/**
 * GET /api/sessions/:id
 * Get a specific session
 */
app.get('/:id', async (c) => {
  const bucketName = c.get('bucketName');
  const sessionId = c.req.param('id');
  validateSessionId(sessionId);
  const session = await new D1SessionRepository(c.env.USAGE_DB).getSession(bucketName, sessionId);
  if (!session) throw new NotFoundError('Session not found');
  return c.json({ session: toWorkspaceApiSession(session) });
});

/**
 * PATCH /api/sessions/:id
 * Update session (e.g., rename)
 */
app.patch('/:id', async (c) => {
  const bucketName = c.get('bucketName');
  const sessionId = c.req.param('id');
  validateSessionId(sessionId);
  const repository = new D1SessionRepository(c.env.USAGE_DB);
  const session = await repository.getSession(bucketName, sessionId);
  if (!session) throw new NotFoundError('Session not found');

  const body = await parseJsonBody(c, UpdateSessionBody);
  validateTabConfigForMode(body.tabConfig, resolveTerminalMode(session.terminalMode));
  const updated = await repository.updateMutable(bucketName, sessionId, {
    ...(body.name ? { name: sanitizeSessionName(body.name) } : {}),
    ...(body.tabConfig ? { tabConfig: body.tabConfig } : {}),
    lastAccessedAt: new Date().toISOString(),
  });
  if (!updated) throw new NotFoundError('Session not found');

  // Omit userId from API response
  return c.json({ session: toWorkspaceApiSession(updated) });
});

/**
 * DELETE /api/sessions/:id
 * Delete a session
 */
app.delete('/:id', sessionDeleteRateLimiter, async (c) => {
  const discardMemory = c.req.query('discardMemory');
  const reqLogger = logger.child({ requestId: c.get('requestId') });
  const bucketName = c.get('bucketName');
  const sessionId = c.req.param('id');
  validateSessionId(sessionId);
  const repository = new D1SessionRepository(c.env.USAGE_DB);
  const session = await repository.getSession(bucketName, sessionId);
  if (!session) throw new NotFoundError('Session not found');

  const generation = session.lifecycleGeneration;
  if (discardMemory !== undefined) {
    if (session.lifecycleState !== 'stopped' || session.shutdown?.phase !== 'memory-not-merged'
      || discardMemory !== `${generation}:${session.responseRevision}`
      || !await repository.deleteAfterShutdown(session, session.responseRevision)) {
      return c.json({ error: 'Recovery state changed; refresh before deleting without consolidation' }, 409);
    }
    return c.json({ success: true, deleted: true, id: sessionId });
  }
  const queued = await maybeQueueShutdown(c.env, session, true);
  if (queued) return queued;
  if (session.lifecycleState === 'stopped') {
    await fencePendingBoundaryStart(c.env, repository, session);
  } else {
    const containerId = getContainerId(bucketName, sessionId);
    const container = getContainer(c.env.CONTAINER, containerId) as unknown as {
      stopSession(input: SessionStopRequest): Promise<boolean>;
    };
    // The DO owns teardown. Fence the lifecycle that selected the legacy path
    // so a recovered Hermes session still goes through the queued save.
    try {
      const stopped = await container.stopSession({ bucket: bucketName, sessionId, generation,
        expectedLifecycleState: session.lifecycleState });
      if (stopped === false) {
        const current = await repository.getSession(bucketName, sessionId);
        if (current?.lifecycleGeneration !== generation) {
          return c.json({ error: 'Session shutdown authority changed' }, 409);
        }
        const queuedAfterRecovery = await maybeQueueShutdown(c.env, current, true);
        if (queuedAfterRecovery) return queuedAfterRecovery;
        if (current.lifecycleState !== 'stopped') {
          return c.json({ error: 'Session shutdown authority changed' }, 409);
        }
        await fencePendingBoundaryStart(c.env, repository, current);
      } else {
        reqLogger.info('Destroyed container', { containerId });
      }
    } catch (err) {
      reqLogger.warn('Could not confirm container destruction; preserving session for retry', {
        containerId,
        errorClass: 'native_destroy_failed',
      });
      throw err;
    }
  }

  if (!await repository.deleteConfirmed(bucketName, sessionId, generation)) {
    return c.json({ error: 'Session shutdown authority changed' }, 409);
  }

  return c.json({ success: true, deleted: true, id: sessionId });
});

/**
 * POST /api/sessions/:id/touch
 * Update lastAccessedAt timestamp
 */
app.post('/:id/touch', async (c) => {
  const bucketName = c.get('bucketName');
  const sessionId = c.req.param('id');
  validateSessionId(sessionId);
  const repository = new D1SessionRepository(c.env.USAGE_DB);
  const updated = await repository.updateMutable(bucketName, sessionId, { lastAccessedAt: new Date().toISOString() });
  if (!updated) throw new NotFoundError('Session not found');

  return c.json({ session: toWorkspaceApiSession(updated) });
});

export default app;
