/**
 * User preferences routes
 * Handles GET/PATCH for current user preferences.
 */
import { Hono } from 'hono';
import { z } from 'zod';
import { AgentTypeSchema, PiSurfaceSchema, SessionModeSchema, SessionWorkspaceSchema, SleepAfterOptions, type Env, type UserPreferences } from '../types';
import { getDashboardTipsKey, getPreferencesKey } from '../lib/kv-keys';
import { patchTourProgress, readTourProgress, tourUpdate } from '../lib/guided-tour-storage';
import { appearancePatch } from '../lib/branding';
import { patchAppearance, readAppearance, readTipsPolicy } from '../lib/branding-storage';
import { authMiddleware, AuthVariables } from '../middleware/auth';
import { ForbiddenError, ValidationError, BucketMigratingError, ManagedEnvironmentUpdatePendingError } from '../lib/error-types';
import { parseJsonBody } from '../lib/request-helpers';
import { createRateLimiter } from '../middleware/rate-limit';
import { isSaasModeActive } from '../lib/onboarding';
import { managedExtensionsDocumentDigest, reconcileAgentConfigs, reseedContextModePlugin, type PriorManagedReleaseSelection } from '../lib/r2-seed';
import { isR2SseDisabledForBucket, isBucketMigrating } from '../lib/r2-migration';
import { getR2Config } from '../lib/r2-config';
import { getEffectiveTier, getTierConfig, getEffectiveTierForUser, isEnterpriseMode } from '../lib/subscription';
import { withEffectiveSessionMode } from '../lib/session-mode';
import { allowedAgents } from '../lib/agent-allowlist';
import { createLogger } from '../lib/logger';
import { hasOwningSessionContainer } from '../lib/session-helpers';
import {
  appendManagedReconciliationTarget,
  getActiveManagedRelease,
  getActiveVerifiedManagedRelease,
  getCachedManagedReleaseByDigest,
  readManagedReconciliationTargets,
} from '../lib/managed-release-active';
import { PRESEED_CONTENT_HASH } from '../lib/agent-seed.generated';
import { codingAgentProjectionIdentity } from '../../scripts/ci/coding-agent-selection-core.mjs';

const logger = createLogger('preferences');

/**
 * REQ-MEM-010 AC4: validate an IANA timezone string for the
 * `PATCH /api/preferences` `userTimezone` field. (REQ-MEM-001 AC4
 * covers how the capture agent uses `$USER_TIMEZONE` at capture time;
 * REQ-MEM-010 AC4 is the
 * preference-endpoint contract that gets the value there.) Browsers
 * throw RangeError on unsupported zones; valid zones round-trip
 * cleanly. This avoids shipping a 400+ entry static zone list while
 * still catching typos and non-existent zones like "Mars/Olympus".
 */
function isValidIanaTz(tz: string): boolean {
  if (!tz) return false;
  try {
    // V8's Intl is case-insensitive (`europe/zurich` resolves), but the
    // container's downstream `TZ="$USER_TIMEZONE" date` on musl is case-
    // sensitive and silently falls back to UTC for non-canonical casing.
    // Round-trip via resolvedOptions().timeZone to require the canonical
    // IANA form so the validator and the consumer agree (code-reviewer M3).
    const resolved = new Intl.DateTimeFormat('en-US', { timeZone: tz }).resolvedOptions().timeZone;
    return resolved === tz;
  } catch {
    return false;
  }
}

const GeneralPreferencesBody = z.object({
  lastAgentType: AgentTypeSchema.optional(),
  herdrEnabled: z.boolean().optional(),
  workspaceSyncEnabled: z.boolean().optional(),
  fastStartEnabled: z.boolean().optional(),
  strictGraphValidation: z.boolean().optional(),
  showTips: z.boolean().optional(),
  sessionMode: SessionModeSchema.optional(),
  defaultWorkspace: SessionWorkspaceSchema.optional(),
  defaultPiSurface: PiSurfaceSchema.optional(),
  sleepAfter: z.enum(SleepAfterOptions as unknown as [string, ...string[]]).optional(),
  userTimezone: z.string().min(1).max(64).refine(isValidIanaTz, {
    message: 'Invalid IANA timezone',
  }).optional(),
}).strict();

const UpdatePreferencesBody = z.union([
  GeneralPreferencesBody,
  z.object({ appearance: appearancePatch.nullable() }).strict(),
]);

function withoutLegacyPresetId(preferences: UserPreferences & { lastPresetId?: unknown }): UserPreferences {
  return Object.fromEntries(
    Object.entries(preferences).filter(([key]) => key !== 'lastPresetId'),
  ) as UserPreferences;
}

function withoutManagedReconciliation(preferences: UserPreferences): UserPreferences {
  return Object.fromEntries(
    Object.entries(preferences).filter(([key]) => key !== 'managedEnvironmentReconciliation'),
  ) as UserPreferences;
}

type TipsChoice = { showTips: boolean; tipsRevision: number };

// Only the separate owner key can establish a personal choice. A reset makes older choices inert.
function visiblePreferences(stored: UserPreferences, env: Env, choice: TipsChoice | null, policy?: Awaited<ReturnType<typeof readTipsPolicy>>) {
  const prefs = withoutManagedReconciliation(withoutLegacyPresetId(stored));
  delete prefs.showTips;
  delete prefs.tipsRevision;
  return {
    ...withEffectiveSessionMode(prefs, env),
    ...policy,
    ...(choice && choice.tipsRevision === policy?.tipsRevision ? { showTips: choice.showTips } : {}),
  };
}

function mergePreferences(
  existing: UserPreferences,
  update: object,
): UserPreferences {
  return { ...existing, ...update };
}

const preferencesPatchRateLimiter = createRateLimiter({
  windowMs: 60_000,
  maxRequests: 20,
  keyPrefix: 'preferences-patch',
});

const app = new Hono<{ Bindings: Env; Variables: AuthVariables }>();

app.use('*', authMiddleware);

app.get('/tours', async (c) => {
  c.header('Cache-Control', 'private, no-store');
  return c.json(await readTourProgress(c.env.USAGE_DB, c.get('bucketName')));
});

app.patch('/tours', async (c) => {
  const change = await parseJsonBody(c, tourUpdate);
  await patchTourProgress(c.env.USAGE_DB, c.get('bucketName'), change);
  return c.body(null, 204);
});

/**
 * GET /api/preferences
 * Get user preferences
 */
app.get('/', async (c) => {
  const bucketName = c.get('bucketName');
  const [stored, choice, policy, appearance] = await Promise.all([
    c.env.KV.get<UserPreferences>(getPreferencesKey(bucketName), 'json'),
    c.env.KV.get<TipsChoice>(getDashboardTipsKey(bucketName), 'json'),
    readTipsPolicy(c.env.USAGE_DB),
    readAppearance(c.env.USAGE_DB, bucketName),
  ]);
  return c.json({ ...visiblePreferences(stored ?? {}, c.env, choice, policy), appearance });
});

/**
 * PATCH /api/preferences
 * Update user preferences (merge)
 */
app.patch('/', preferencesPatchRateLimiter, async (c) => {
  const bucketName = c.get('bucketName');

  const input = await parseJsonBody(c, UpdatePreferencesBody);
  if ('appearance' in input) {
    const appearance = await patchAppearance(c.env.USAGE_DB, bucketName, input.appearance);
    if (!appearance) throw new ForbiddenError('Personal appearance overrides are disabled.');
    return c.json({ appearance });
  }
  const { showTips, ...parsedBody } = input;

  // REQ-ENTERPRISE-001 AC2: enterprise never honors a client-supplied session-mode
  // downgrade — the write path is coerced to Pro so a stale client cannot regress
  // the stored value or trigger a default-mode reconcile of a live bucket.
  const enterpriseBody = parsedBody.sessionMode && isEnterpriseMode(c.env)
    ? { ...parsedBody, sessionMode: 'advanced' as const }
    : parsedBody;
  const body = enterpriseBody.sessionMode === 'default'
    ? { ...enterpriseBody, defaultWorkspace: 'terminal' as const }
    : enterpriseBody;

  const key = getPreferencesKey(bucketName);
  const stored = await c.env.KV.get<UserPreferences & { lastPresetId?: unknown }>(key, 'json') || {};
  const existing = withoutLegacyPresetId(stored);

  // Enterprise deploys restrict the selectable agent set to the wizard-chosen
  // active agents (REQ-ENTERPRISE-003). Outside enterprise mode allowedAgents()
  // returns all 7, so this never rejects.
  if (body.lastAgentType && !(await allowedAgents(c.env)).includes(body.lastAgentType)) {
    throw new ValidationError(`Agent type '${body.lastAgentType}' is not available in this deployment`);
  }

  const enterprise = isEnterpriseMode(c.env);
  const effectiveRequestedMode = enterprise
    ? 'advanced'
    : body.sessionMode ?? existing.sessionMode ?? 'default';
  if (body.defaultWorkspace === 'vscode' && effectiveRequestedMode !== 'advanced') {
    throw new ValidationError("Workspace 'vscode' requires Advanced session mode");
  }

  // Enterprise deploys grant advanced mode to every user, so the SaaS
  // advanced-mode availability gate is bypassed. No-op when the flag is unset.
  if ((body.sessionMode || body.defaultWorkspace === 'vscode') && isSaasModeActive(c.env.SAAS_MODE) && !enterprise) {
    const user = c.get('user');
    // Gate on the billing-derived effective tier's allowed modes, so a user
    // whose subscription lapsed (canceled/past_due/expired) loses advanced mode
    // even if a stale subscribedMode still reads 'advanced'.
    const tiers = await getTierConfig(c.env.KV);
    const entitlements = getEffectiveTierForUser(user, tiers, c.env);
    if (body.sessionMode === 'advanced' && !entitlements.allowedModes.includes('advanced') && user.role !== 'admin') {
      throw new ValidationError(`Session mode '${body.sessionMode}' not available for your subscription`);
    }
    if (body.defaultWorkspace === 'vscode' && !entitlements.allowedModes.includes('advanced') && user.role !== 'admin') {
      throw new ValidationError("Workspace 'vscode' not available for your subscription");
    }
  }

  // REQ-ENTERPRISE-020: a sessionMode change triggers an R2 agent-config reconcile below;
  // refuse it while the bucket's encryption regime is migrating so configs are never written
  // in the wrong (pre-flip) regime. Non-R2 preference changes are unaffected.
  if (body.sessionMode && body.sessionMode !== existing.sessionMode) {
    // The no-hot-mutation gate applies only while curation is active or while a prior
    // curated state must converge back to baked content. An unconfigured deployment
    // keeps byte-identical baked behavior (REQ-STOR-022) and never sees this error.
    let managedGateApplies = Boolean(
      existing.managedEnvironmentApplied || existing.managedEnvironmentReconciliation,
    );
    if (!managedGateApplies) {
      try {
        managedGateApplies = Boolean(await getActiveManagedRelease(c.env));
      } catch (err) {
        // Fail closed with the same typed error as the session check below rather than a
        // generic 500, but keep the cause: an unverified release and a transient KV/R2
        // read failure are indistinguishable from the response alone.
        logger.warn('Managed release resolution failed; failing closed', { error: String(err) });
        throw new ManagedEnvironmentUpdatePendingError();
      }
    }
    if (managedGateApplies && await hasOwningSessionContainer(c.env, bucketName)) {
      throw new ManagedEnvironmentUpdatePendingError();
    }
    if (await isBucketMigrating(c.env, bucketName)) throw new BucketMigratingError();
  }

  const projectionIdentity = body.sessionMode && body.sessionMode !== existing.sessionMode
    ? codingAgentProjectionIdentity(c.env.CODING_AGENTS)
    : undefined;
  const tipsKey = getDashboardTipsKey(bucketName);
  const priorChoice = showTips === undefined ? await c.env.KV.get<TipsChoice>(tipsKey, 'json') : null;
  const policy = showTips !== undefined || priorChoice ? await readTipsPolicy(c.env.USAGE_DB) : undefined;
  const updated = mergePreferences(existing, body);
  const tipsOnly = showTips !== undefined && !Object.keys(body).length;
  if (!tipsOnly) await c.env.KV.put(key, JSON.stringify(updated));

  // Auto-reconcile preseed when sessionMode changes so the next session
  // picks up the correct skills/agents/rules without manual Recreate click.
  if (body.sessionMode && body.sessionMode !== existing.sessionMode) {
    let managedInvolved = Boolean(
      existing.managedEnvironmentApplied || existing.managedEnvironmentReconciliation,
    );
    let preserveConcurrentPreferences = false;
    try {
      const user = c.get('user');
      const effectiveTier = getEffectiveTier(user.subscriptionTier, user.accessTier, user.billingStatus, user.billingPeriodEnd, c.env);
      const contextModeEnabled = effectiveTier === 'unlimited' && body.sessionMode === 'advanced';
      const { endpoint } = await getR2Config(c.env);
      // REQ-ENTERPRISE-020: reconcile in the bucket's current regime so a Governed Mode
      // (plain) bucket gets plaintext configs, not unreadable SSE-C ones.
      const r2SseDisabled = await isR2SseDisabledForBucket(c.env, bucketName);
      const activeManagedRelease = await getActiveVerifiedManagedRelease(c.env);
      const activeDescriptor = activeManagedRelease ? await getActiveManagedRelease(c.env) : null;
      if (
        activeManagedRelease
        && (!activeDescriptor
          || activeDescriptor.digest !== activeManagedRelease.digest
          || activeDescriptor.pointer.sequence !== activeManagedRelease.release.sequence)
      ) {
        throw new Error('Managed release descriptor changed before reconciliation');
      }
      const resourcePolicy = activeDescriptor?.resourcePolicy ?? 'mutable';
      if (activeManagedRelease) managedInvolved = true;
      let priorManagedRelease: PriorManagedReleaseSelection | undefined;
      if (existing.managedEnvironmentApplied) {
        const priorRelease = activeManagedRelease?.digest === existing.managedEnvironmentApplied.digest
          ? { compressed: activeManagedRelease.compressed, release: activeManagedRelease.release }
          : await getCachedManagedReleaseByDigest(c.env, existing.managedEnvironmentApplied.digest);
        if (!priorRelease) throw new Error('Previously applied managed release is missing from the verified deployment cache');
        priorManagedRelease = {
          digest: existing.managedEnvironmentApplied.digest,
          mode: existing.managedEnvironmentApplied.mode,
          ...priorRelease,
        };
      }
      const existingTargets = readManagedReconciliationTargets(existing.managedEnvironmentReconciliation);
      const expectedReconciliationTargets = activeManagedRelease
        ? appendManagedReconciliationTarget(existingTargets, {
            digest: activeManagedRelease.digest,
            sequence: activeManagedRelease.release.sequence,
            mode: body.sessionMode,
            projectionIdentity: projectionIdentity!,
          })
        : existingTargets;
      const interruptedManagedReleases: PriorManagedReleaseSelection[] = [];
      for (const target of existingTargets) {
        if (
          activeManagedRelease
          && target.digest === activeManagedRelease.digest
          && target.mode === body.sessionMode
          && target.projectionIdentity === projectionIdentity
        ) {
          if (target.sequence !== activeManagedRelease.release.sequence) {
            throw new Error('Managed reconciliation target identity conflicts with active content');
          }
          continue;
        }
        const content = activeManagedRelease && target.digest === activeManagedRelease.digest
          ? { compressed: activeManagedRelease.compressed, release: activeManagedRelease.release }
          : await getCachedManagedReleaseByDigest(c.env, target.digest);
        if (!content || content.release.sequence !== target.sequence) {
          throw new Error('Interrupted managed release identity is unavailable or conflicting');
        }
        interruptedManagedReleases.push({
          digest: target.digest,
          mode: target.mode,
          compressed: content.compressed,
          release: content.release,
        });
      }
      const managedOptions = activeManagedRelease
        ? {
            managedRelease: { digest: activeManagedRelease.digest, compressed: activeManagedRelease.compressed, release: activeManagedRelease.release },
            resourcePolicy,
            codingAgents: c.env.CODING_AGENTS,
            projectionIdentity: projectionIdentity!,
            ...(priorManagedRelease && { priorManagedRelease }),
            ...(interruptedManagedReleases.length > 0 && { interruptedManagedReleases }),
          }
        : priorManagedRelease
          ? {
              managedRelease: null,
              priorManagedRelease,
              ...(interruptedManagedReleases.length > 0 && { interruptedManagedReleases }),
            }
          : interruptedManagedReleases.length > 0
            ? { managedRelease: null, interruptedManagedReleases }
            : {};
      if (activeManagedRelease) {
        const latestBeforeJournal = await c.env.KV.get<UserPreferences>(key, 'json') ?? updated;
        if (
          latestBeforeJournal.sessionMode !== updated.sessionMode
          || JSON.stringify(latestBeforeJournal.managedEnvironmentApplied)
            !== JSON.stringify(updated.managedEnvironmentApplied)
          || JSON.stringify(latestBeforeJournal.managedEnvironmentReconciliation)
            !== JSON.stringify(updated.managedEnvironmentReconciliation)
        ) {
          preserveConcurrentPreferences = true;
          throw new Error('Preferences changed before managed reconciliation started');
        }
        await c.env.KV.put(key, JSON.stringify({
          ...latestBeforeJournal,
          managedEnvironmentReconciliation: { targets: expectedReconciliationTargets },
        }));
      }
      const validateManagedTarget = async (): Promise<void> => {
        const currentActive = await getActiveManagedRelease(c.env);
        const current = await c.env.KV.get<UserPreferences>(key, 'json') ?? {};
        if (
          currentActive?.digest !== activeManagedRelease?.digest
          || currentActive?.pointer.sequence !== activeManagedRelease?.release.sequence
          || (currentActive?.resourcePolicy ?? 'mutable') !== resourcePolicy
          || codingAgentProjectionIdentity(c.env.CODING_AGENTS) !== projectionIdentity
          || current.sessionMode !== updated.sessionMode
          || await isR2SseDisabledForBucket(c.env, bucketName) !== r2SseDisabled
          || JSON.stringify(current.managedEnvironmentApplied) !== JSON.stringify(updated.managedEnvironmentApplied)
          || JSON.stringify(current.managedEnvironmentReconciliation?.targets ?? []) !== JSON.stringify(expectedReconciliationTargets)
        ) {
          preserveConcurrentPreferences = true;
          throw new Error('Managed reconciliation target changed before finalization');
        }
        if (await isBucketMigrating(c.env, bucketName)) throw new BucketMigratingError();
        if (await hasOwningSessionContainer(c.env, bucketName)) throw new ManagedEnvironmentUpdatePendingError();
      };
      const result = await reconcileAgentConfigs(c.env, bucketName, endpoint, body.sessionMode, {
        overwrite: true,
        cleanup: true,
        contextModeEnabled,
        r2SseDisabled,
        codingAgents: c.env.CODING_AGENTS,
        projectionIdentity: projectionIdentity!,
        ...managedOptions,
        ...(managedInvolved ? { beforeCleanup: validateManagedTarget } : {}),
      });
      if ((activeManagedRelease || priorManagedRelease) && result.warnings.length > 0) {
        throw new Error(`Managed reconciliation did not complete: ${result.warnings[0]}`);
      }
      if (activeManagedRelease) {
        await reseedContextModePlugin(c.env, bucketName, endpoint, contextModeEnabled, r2SseDisabled, c.env.CODING_AGENTS);
      }

      if (managedInvolved) await validateManagedTarget();
      const nextManagedEnvironmentApplied = activeManagedRelease
        ? {
            digest: activeManagedRelease.digest,
            projectionIdentity: projectionIdentity!,
            managedExtensionsDigest: await managedExtensionsDocumentDigest(activeManagedRelease),
            sequence: activeManagedRelease.release.sequence,
            mode: body.sessionMode,
            resourcePolicy,
            ...(result.managedPathsDigest ? { managedPathsDigest: result.managedPathsDigest } : {}),
            appliedAt: new Date().toISOString(),
          }
        : null;
      const latest = await c.env.KV.get<UserPreferences>(key, 'json') ?? updated;
      if (
        latest.sessionMode !== updated.sessionMode
        || codingAgentProjectionIdentity(c.env.CODING_AGENTS) !== projectionIdentity
        || JSON.stringify(latest.managedEnvironmentApplied)
          !== JSON.stringify(updated.managedEnvironmentApplied)
        || JSON.stringify(latest.managedEnvironmentReconciliation?.targets ?? [])
          !== JSON.stringify(expectedReconciliationTargets)
      ) {
        preserveConcurrentPreferences = true;
        throw new Error('Managed reconciliation preference state changed before publication');
      }
      const withoutManagedState = Object.fromEntries(
        Object.entries(latest).filter(([preferenceKey]) => (
          preferenceKey !== 'managedEnvironmentApplied'
          && preferenceKey !== 'managedEnvironmentReconciliation'
        )),
      ) as UserPreferences;
      const applied: UserPreferences = nextManagedEnvironmentApplied
        ? { ...withoutManagedState, managedEnvironmentApplied: nextManagedEnvironmentApplied }
        : {
            ...withoutManagedState,
            lastPreseedHash: PRESEED_CONTENT_HASH,
            lastPreseedProjectionIdentity: projectionIdentity!,
          };
      await c.env.KV.put(key, JSON.stringify(applied));

      logger.info('Auto-reconciled agent configs on preferences change', {
        bucketName,
        previousMode: existing.sessionMode ?? 'default',
        newMode: body.sessionMode,
        contextModeEnabled,
        managedReleaseDigest: activeManagedRelease?.digest,
        written: result.written.length,
        deleted: result.deleted.length,
      });
    } catch (err) {
      // Managed reconciliation is not best-effort: reporting success here would hide a
      // partially reconciled bucket and a skipped applied stamp, and the next container
      // start would then reject with MANAGED_ENVIRONMENT_UPDATE_PENDING and no cause.
      // Restore pre-request user preferences after reconciliation failure, but retain the
      // target journal. A conflict abort preserves the newer preference record instead.
      if (managedInvolved) {
        if (!preserveConcurrentPreferences) {
          // Best-effort: a failing restore must not replace the reconciliation error that
          // this branch exists to report.
          try {
            const latest = await c.env.KV.get<UserPreferences>(key, 'json') ?? {};
            await c.env.KV.put(key, JSON.stringify({
              ...existing,
              ...(latest.managedEnvironmentReconciliation
                ? { managedEnvironmentReconciliation: latest.managedEnvironmentReconciliation }
                : {}),
            }));
          } catch (restoreErr) {
            logger.error('Failed to restore preferences after managed reconcile failure', restoreErr instanceof Error ? restoreErr : new Error(String(restoreErr)));
          }
        }
        throw err;
      }
      logger.warn('Auto-reconcile on preferences change failed (non-fatal)', { error: String(err) });
    }
  }

  // For tips saves, use the merged values unless reconciliation could have changed them.
  // KV may still return the previous record. Finish all reads before writing the choice.
  const useMerged = showTips !== undefined && (!body.sessionMode || body.sessionMode === existing.sessionMode);
  const current = useMerged ? updated : await c.env.KV.get<UserPreferences>(key, 'json') ?? updated;
  if (showTips !== undefined && policy) {
    const choice = { showTips, tipsRevision: policy.tipsRevision };
    await c.env.KV.put(tipsKey, JSON.stringify(choice));
    return c.json(visiblePreferences(current, c.env, choice, policy));
  }
  return c.json(visiblePreferences(current, c.env, priorChoice, policy));
});

export default app;
