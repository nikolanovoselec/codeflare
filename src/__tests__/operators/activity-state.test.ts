/// <reference types="@cloudflare/vitest-plugin/types" />
/**
 * Test navigation: Instrumented native-context admission/checkpoint/fencing outcomes; separate workerd fixtures cover RPC and eviction.
 * Fixtures are local/CI evidence, not production deployment or live Access acceptance.
 * Requirement IDs in describe blocks link each behavior to sdd/spec/operators.md.
 */
import { describe, expect, it, vi } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import { OperatorRegistry } from '../../operators/registry';
import { OperatorActivity, createOperatorIntentDigest } from '../../operators/activity';
import { operatorOwnerKey } from '../../operators/browser-activity';
import { createOperatorExecutionContext } from '../../operators/execution-context';
import { resetJWKSCache, verifyHumanAccessJWT, type VerifiedHumanAccessClaims } from '../../lib/jwt';
import { verifyOperatorSync } from '../../operators/sync-verification';
import { OwnedOperatorSessionService } from '../../operators/owned-session';
import { ContainerOwnedSessionRuntime, type OperatorContainerStub } from '../../operators/owned-session-runtime';
import { operatorActivitySessionStore, type OperatorActivityStub } from '../../operators/owned-session-production';

// Native SQLite Activity storage/context supplies instrumented state coverage.
// The separate Wrangler fixture remains the authority for cross-DO RPC and eviction.
async function withActivity(
  test: (objects: { activity: OperatorActivity; registry: OperatorRegistry; token: string;
    ctx: DurableObjectState; activityEnv: ConstructorParameters<typeof OperatorActivity>[1]; deadline: number }) => Promise<void>,
  admitted = true,
  started = true,
): Promise<void> {
  const namespace = (env as unknown as { OPERATOR_ACTIVITY: DurableObjectNamespace }).OPERATOR_ACTIVITY;
  const stub = namespace.getByName(`activity-state-${crypto.randomUUID()}`);
  await runInDurableObject(stub, async (_instance, ctx) => {
    // Registration/admission keys are distinct from the host DO's own storage.
    const registry = new OperatorRegistry(ctx, env as ConstructorParameters<typeof OperatorRegistry>[1]);
    const activityEnv = {
      ...env,
      OPERATOR_REGISTRY: { getByName: () => registry } as unknown as DurableObjectNamespace<OperatorRegistry>,
    } as unknown as ConstructorParameters<typeof OperatorActivity>[1];
    const activity = new OperatorActivity(ctx, activityEnv);
    const token = 's'.repeat(43);
    const deadline = Date.now() + 60_000;
    if (admitted) {
      expect((await registry.create('operator')).ok).toBe(true);
      expect((await registry.approve('operator', 'a'.repeat(64), 1)).ok).toBe(true);
      expect((await registry.setEnabled('operator', true, 2)).ok).toBe(true);
      const verifier = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))))
        .map(byte => byte.toString(16).padStart(2, '0')).join('');
      await activity.prepare({ operatorId: 'operator', activityId: 'activity', intentDigest: 'b'.repeat(64),
        expectedRevision: 3, deadline, startExpiresAt: Date.now() + 60_000, startVerifier: verifier });
      if (started) expect(await activity.start(token)).toEqual({ ok: true, phase: 'queued' });
    }
    await test({ activity, registry, token, ctx, activityEnv, deadline });
  });
}
it('REQ-OPERATOR-058/047/048: AC1 cold preparation retains only parent execution authority, without a Host binding', async () => {
  await withActivity(async ({ ctx, activityEnv, deadline }) => {
    const securedEnv = { ...activityEnv, ENCRYPTION_KEY: btoa('s'.repeat(32)) };
    const activity = new OperatorActivity(ctx, securedEnv);
    const human = { subject: 'source-owner', email: 'owner@example.test', issuer: 'https://access.example.test',
      audiences: ['aud'], issuedAt: Math.floor(Date.now() / 1000) - 1, expiresAt: Math.ceil(deadline / 1000) + 1 };
    const context = await createOperatorExecutionContext({ activityId: 'activity', operatorId: 'dispatcher',
      artifactDigest: 'a'.repeat(64), policyDigest: 'b'.repeat(64), human, accessJwt: 'synthetic.source.assertion' }, securedEnv);
    const invocationJson = '{"repository":"owner/repo"}';
    expect(await activity.prepareAuthorized({ activityId: 'activity', operatorId: 'dispatcher', installationId: 'installation',
      expectedRevision: 1, expectedInstallationRevision: 1, expectedControlsRevision: 1, deadline,
      startExpiresAt: deadline, startVerifier: 'c'.repeat(64),
      intentDigest: await createOperatorIntentDigest('dispatcher', 'activity', invocationJson) }, context, invocationJson))
      .toEqual({ ok: true, phase: 'prepared' });
    const cold = new OperatorActivity(ctx, securedEnv);
    expect(await cold.getExecutionContext()).toMatchObject({ activityId: 'activity', operatorId: 'dispatcher' });
    expect(await cold.getRuntimePlan()).toBeNull();
    expect(await cold.getAdmission()).toMatchObject({ activityId: 'activity', phase: 'prepared', receipt: null });
  }, false, false);
});

const update = { schemaVersion: 1, status: 'waiting', checkpoint: { step: 1 } };
function ownedSessionFixture() {
  return {
    schemaVersion: 1 as const, requestId: 'request-1', requestDigest: 'd'.repeat(64), activityId: 'activity',
    ownerBucket: 'owner-bucket', sessionId: 'session-1', status: 'reserved' as const,
    profile: { schemaVersion: 1 as const, activityId: 'activity', operatorId: 'operator', sessionId: 'session-1',
      ownerBucket: 'owner-bucket', policyDigest: 'e'.repeat(64), deadline: Date.now() + 60_000,
      outputPrefix: 'Operators/',
      human: { subject: 'human', email: 'human@example.test', issuer: 'https://access.example.test/', audiences: ['aud'] },
      policy: { schemaVersion: 1 as const, networkHosts: [], github: { repositories: [], methods: [] },
        storage: { readPrefixes: ['operator-fixtures/'], writePrefixes: ['operator-fixtures/'] },
        inference: { routeIds: ['route'], defaultRouteId: 'route', reasoningLevels: ['off'],
          defaultReasoningLevel: 'off', inheritUserDefaults: false } },
      jwtPolicy: { mode: 'off' as const, destinations: [] },
      piProfile: { provider: 'codeflare-gateway', model: 'route', thinkingLevel: 'off',
        systemPrompt: 'fixed', tools: ['write'] },
    },
  };
}

const conductorNativeSelection = { source: 'pi-native' as const, provider: 'openai-codex', model: 'gpt-6.1-sol',
  api: 'openai-codex-responses', reasoningLevel: 'low' as const, profileDigest: '9'.repeat(64) };
async function withNativeConductor(test: (activity: OperatorActivity, ctx: DurableObjectState,
  activityEnv: ConstructorParameters<typeof OperatorActivity>[1]) => Promise<void>, piReasoningOverride?: 'low') {
  await withActivity(async ({ ctx, activityEnv, token, deadline }) => {
    const claims = { subject: 'owner', email: 'owner@example.test', issuer: 'https://access.example.test',
      audiences: ['aud'], issuedAt: Math.floor(Date.now() / 1000) - 1, expiresAt: Math.floor(deadline / 1000) + 1 };
    const policy = { capabilities: ['session', 'pi', 'storage'], resourceProfileId: 'review-profile', loggingEnabled: false,
      inference: { allowedSources: ['pi-native'], routeIds: [], defaultRouteId: null, reasoningLevels: ['low'],
        defaultReasoningLevel: 'low', inheritUserDefaults: false } };
    const selection = { controlsRevision: 1,
      operator: { operatorId: 'operator', revision: 1, profile: 'conductor', policy },
      installation: { id: 'installation', revision: 1, policy, ...(piReasoningOverride ? { piReasoningOverride } : {}) },
      release: { id: 'release', bundleDigest: 'a'.repeat(64) } };
    const securedEnv = { ...activityEnv, ENCRYPTION_KEY: btoa('n'.repeat(32)), OPERATOR_REGISTRY: { getByName: () => ({
      admitManagement: async (input: Record<string, unknown>) => ({ ok: true, value: { ...input, selection, admittedAt: Date.now() } }),
      upsertOwnedActivity: async () => {},
    }) } } as unknown as ConstructorParameters<typeof OperatorActivity>[1];
    const activity = new OperatorActivity(ctx, securedEnv);
    const policyDigest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',
      new TextEncoder().encode(JSON.stringify(policy))))).map(byte => byte.toString(16).padStart(2, '0')).join('');
    const execution = await createOperatorExecutionContext({ activityId: 'activity', operatorId: 'operator',
      artifactDigest: selection.release.bundleDigest, policyDigest, human: claims, accessJwt: 'private.fixture.jwt' }, securedEnv);
    const invocationJson = JSON.stringify({ resources: { inference: conductorNativeSelection } });
    const startVerifier = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',
      new TextEncoder().encode(token)))).map(byte => byte.toString(16).padStart(2, '0')).join('');
    expect(await activity.prepareAuthorized({ activityId: 'activity', operatorId: 'operator', installationId: 'installation',
      expectedRevision: 1, expectedInstallationRevision: 1, expectedControlsRevision: 1, deadline,
      startExpiresAt: deadline, startVerifier,
      intentDigest: await createOperatorIntentDigest('operator', 'activity', invocationJson) }, execution, invocationJson))
      .toEqual({ ok: true, phase: 'prepared' });
    expect(await activity.start(token)).toEqual({ ok: true, phase: 'queued' });
    expect(await activity.beginDrive()).toMatchObject({ ok: true, state: { generation: 1, status: 'running' } });
    await test(activity, ctx, securedEnv);
  }, false, false);
}

describe('REQ-OPERATOR-024 AC6: per-operation receipts remain independent of cleanup', () => {
  describe.each(['stopped', 'unknown', 'failed'] as const)('controlled stop outcome %s', cleanup => {
    it.each(['absent', 'prepared', 'uploaded-only', 'missing-manifest', 'missing-file',
      'read-failed', 'corrupt-file', 'verified'] as const)(
      'retains exact %s evidence without borrowing a verified sibling receipt', fault =>
        withNativeConductor(async (activity, ctx, activityEnv) => {
          const fixture = ownedSessionFixture();
          // This matrix reaches getContainerId, which requires 8–24 lowercase alphanumeric characters.
          const sessionId = 'session1';
          const session = { ...fixture, sessionId, profile: { ...fixture.profile, sessionId } };
          const context = (await activity.getExecutionContext())!;
          const deadline = (await activity.getRuntimePlan())!.deadline;
          const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
          const hash = async (bytes: Uint8Array) => Array.from(new Uint8Array(
            await crypto.subtle.digest('SHA-256', Uint8Array.from(bytes)))).map(byte => byte.toString(16).padStart(2, '0')).join('');
          const objects = new Map<string, Uint8Array>();
          const read = async (key: string, maxBytes: number) => {
            if (fault === 'read-failed' && key === 'Operators/target.txt') throw new Error('Storage unavailable');
            const bytes = objects.get(key);
            if (bytes && bytes.byteLength > maxBytes) throw new Error('Read exceeds bound');
            return bytes ?? null;
          };
          const operation = async (operationId: string) => {
            const content = new TextEncoder().encode(`${operationId} durable bytes`);
            const path = `${operationId}.txt`;
            const requestDigest = await hash(encode({ operationId, path }));
            const scope = { operationId, activityId: 'activity', sessionId: session.sessionId, requestDigest,
              policyDigest: context.policyDigest, prefix: `.codeflare/operators/activity/${operationId}/`,
              filePrefix: 'Operators/', deadline };
            const manifest = encode({ schemaVersion: 1, activityId: scope.activityId, sessionId: scope.sessionId,
              operationId, requestDigest, policyDigest: scope.policyDigest,
              files: [{ path, size: content.byteLength, sha256: await hash(content) }] });
            const expected = { ...scope, manifestDigest: await hash(manifest) };
            objects.set(`${scope.prefix}manifest.json`, manifest);
            objects.set(`Operators/${path}`, content);
            const keys = [`Operators/${path}`];
            const preparation = { operationId, sessionId: scope.sessionId, requestDigest,
              policyDigest: scope.policyDigest, prefix: scope.prefix, keys, deadline };
            return { expected, preparation, keys, content };
          };
          const sibling = await operation('sibling');
          expect(await activity.prepareSync(sibling.preparation)).toEqual({ ok: true, phase: 'prepared' });
          expect(await activity.recordSyncUploaded('sibling', sibling.expected.manifestDigest))
            .toEqual({ ok: true, phase: 'uploaded' });
          const siblingEvidence = await verifyOperatorSync(sibling.expected, read);
          expect(await activity.recordSyncVerified('sibling', siblingEvidence)).toEqual({ ok: true, phase: 'verified' });

          const target = await operation('target');
          if (fault !== 'absent') {
            expect(await activity.prepareSync(target.preparation)).toEqual({ ok: true, phase: 'prepared' });
            if (fault !== 'prepared') {
              expect(await activity.recordSyncUploaded('target', target.expected.manifestDigest))
                .toEqual({ ok: true, phase: 'uploaded' });
            }
          }
          // A real receipt for another operation cannot fill the missing/uncertain one.
          expect(await activity.recordSyncVerified('target', siblingEvidence)).toEqual({ ok: false,
            reason: fault === 'absent' ? 'not-prepared' : 'evidence-mismatch' });
          if (fault === 'missing-manifest') objects.delete(`${target.expected.prefix}manifest.json`);
          if (fault === 'missing-file') objects.delete(target.keys[0]);
          if (fault === 'corrupt-file') {
            const corrupt = target.content.slice();
            corrupt[0] ^= 1; // Same size: only the independent hash check detects this corruption.
            objects.set(target.keys[0], corrupt);
          }
          if (fault === 'verified') {
            const evidence = await verifyOperatorSync(target.expected, read);
            expect(evidence).toEqual({ manifestDigest: target.expected.manifestDigest,
              filesVerified: 1, bytesVerified: target.content.byteLength });
            expect(await activity.recordSyncVerified('target', evidence)).toEqual({ ok: true, phase: 'verified' });
          } else if (!['absent', 'prepared', 'uploaded-only'].includes(fault)) {
            await expect(verifyOperatorSync(target.expected, read)).rejects.toThrow('Operator sync evidence verification failed');
          }
          const before = await activity.getSync('target');
          if (fault === 'absent') expect(before).toBeNull();
          else expect(before).toEqual({ operationId: 'target', sessionId: session.sessionId,
            requestDigest: target.expected.requestDigest, policyDigest: context.policyDigest,
            prefix: target.expected.prefix, keys: target.keys, deadline,
            phase: fault === 'verified' ? 'verified' : fault === 'prepared' ? 'prepared' : 'uploaded',
            manifestDigest: fault === 'prepared' ? null : target.expected.manifestDigest,
            evidence: fault === 'verified' ? { filesVerified: 1, bytesVerified: target.content.byteLength } : null });
          const siblingBefore = await activity.getSync('sibling');
          expect(siblingBefore).toMatchObject({ operationId: 'sibling', phase: 'verified',
            manifestDigest: sibling.expected.manifestDigest,
            evidence: { filesVerified: 1, bytesVerified: sibling.content.byteLength } });

          expect(await activity.saveOwnedSession(session)).toEqual({ ok: true });
          for (const status of ['configuring', 'configured', 'starting', 'ready'] as const) {
            expect(await activity.saveOwnedSession({ ...session, status })).toEqual({ ok: true });
          }
          // Only the external stop RPC is controlled. The actual runtime, service, store adapter
          // and Activity persist the outcome; none of this asserts physical destruction.
          let enterStop!: () => void;
          let releaseStop!: () => void;
          const stopEntered = new Promise<void>(resolve => { enterStop = resolve; });
          const stopReleased = new Promise<void>(resolve => { releaseStop = resolve; });
          const runtime = new ContainerOwnedSessionRuntime({ activityId: session.activityId,
            ownerBucket: session.ownerBucket, sessionId: session.sessionId, userEmail: session.profile.human.email,
            userGroups: [], routes: { routeCatalog: [], defaultRoute: '', defaultReasoning: '',
              routeContextWindows: {}, routeReasoningLevels: {}, modelDisplayNames: {} },
            bootstrap: { r2AccessKeyId: 'fixture', r2SecretAccessKey: 'fixture', r2AccountId: 'fixture',
              r2Endpoint: 'https://r2.example.test', workspaceSyncEnabled: false, fastStartEnabled: true,
              sessionMode: 'advanced', sessionWorkspace: 'terminal', terminalMode: 'classic', managedResourcePolicy: 'exclusive' },
            resolve: () => ({ stopOperatorSession: async (activityId: string, sessionId: string) => {
              if (activityId !== session.activityId || sessionId !== session.sessionId) throw new Error('Wrong owner');
              enterStop();
              await stopReleased;
              if (cleanup === 'failed') throw new Error('Stop RPC failed');
              return cleanup;
            } } as OperatorContainerStub) });
          const service = new OwnedOperatorSessionService(operatorActivitySessionStore(activity as unknown as OperatorActivityStub), runtime);
          const status = cleanup === 'stopped' ? 'stopped' : 'unknown';
          const pendingStop = service.stop({ activityId: session.activityId, ownerBucket: session.ownerBucket, drain: false });
          try {
            await Promise.race([stopEntered, pendingStop.then(() => { throw new Error('Stop settled before the RPC barrier'); })]);
            expect(await activity.getOwnedSession()).toMatchObject({ sessionId: session.sessionId, status: 'stopping' });
            expect(await activity.getSync('target')).toEqual(before);
            expect(await activity.getSync('sibling')).toEqual(siblingBefore);
          } finally { releaseStop(); }
          expect(await pendingStop).toMatchObject({ activityId: session.activityId, sessionId: session.sessionId, status });
          const cold = new OperatorActivity(ctx, activityEnv);
          expect(await cold.getOwnedSession()).toMatchObject({ sessionId: session.sessionId, status });
          expect(await cold.getSync('target')).toEqual(before);
          expect(await cold.getSync('sibling')).toEqual(siblingBefore);
          expect(await cold.authorizeSyncRead(target.keys[0], target.content.byteLength))
            .toEqual({ ok: fault === 'verified' });
        }));
  });
});

it('REQ-OPERATOR-085: only the matching parent Conductor stop confirms cleanup across cold owner reads', () =>
  withNativeConductor(async (activity, ctx, activityEnv) => {
    const context = (await activity.getExecutionContext())!;
    const ownerKey = await operatorOwnerKey(context.owner);
    const fixture = ownedSessionFixture();
    const session = { ...fixture, profile: { ...fixture.profile, policyDigest: context.policyDigest,
      deadline: (await activity.getRuntimePlan())!.deadline, human: { ...context.owner, issuer: new URL(context.owner.issuer).href } } };
    const result = { cleanup: 'stopped', sdkCleanupReleased: true };
    expect(await activity.saveOwnedSession(session)).toEqual({ ok: true });
    expect(await activity.commitDrive(1, { schemaVersion: 1, status: 'completed', checkpoint: null, result })).toMatchObject({ ok: true });
    expect(await activity.getBrowserDetail()).toMatchObject({ cleanupStatus: 'unknown', collectionStatus: 'ready', result });
    for (const status of ['stopping', 'unknown', 'stopping', 'stopped'] as const) {
      expect(await activity.saveOwnedSession({ ...session, status })).toEqual({ ok: true });
      const cold = new OperatorActivity(ctx, activityEnv);
      const summary = await cold.getBrowserSummary(ownerKey);
      expect(summary).toMatchObject({ cleanupStatus: status, executionStatus: 'completed', collectionStatus: 'ready', sessionId: null });
      expect(JSON.stringify(summary)).not.toMatch(/owner-bucket|session-1|request-1|@example|sdkCleanupReleased/);
      if (status === 'stopped') expect(summary).toMatchObject({ cleanupEvidence: 'owned-session-stopped' });
      else expect(summary).not.toHaveProperty('cleanupEvidence');
      expect(await cold.getBrowserDetail()).toMatchObject({ ...summary, result });
    }
    expect(await activity.collectBrowserResult()).toMatchObject({ ok: true, detail: { cleanupStatus: 'stopped',
      cleanupEvidence: 'owned-session-stopped', collectionStatus: 'consumed', result } });
    const stopped = await activity.getOwnedSession();
    for (const invalid of [{ ...stopped, activityId: 'other' }, { ...stopped, sessionId: 'other' },
      { ...stopped, requestDigest: 'invalid' }, { ...stopped, profile: { ...session.profile, policyDigest: '0'.repeat(64) } },
      { ...stopped, profile: { ...session.profile, operatorId: 'other' } }, { ...stopped, profile: { ...session.profile,
        human: { ...session.profile.human, subject: 'other' } } }, { status: 'stopped' }]) {
      await ctx.storage.put('ownedSession', invalid);
      const detail = await activity.getBrowserDetail();
      expect(detail).toMatchObject({ cleanupStatus: 'unknown', result });
      expect(detail).not.toHaveProperty('cleanupEvidence');
    }
  }));

describe('REQ-OPERATOR-007/047: durable Conductor native recovery without logging', () => {
  it.each([{ override: undefined, source: 'inherited' }, { override: 'low' as const, source: 'installation' }])(
    'shows effective native reasoning origin $source without changing admitted inference identity', async ({ override, source }) => {
      await withNativeConductor(async activity => {
        expect((await activity.getBrowserDetail())?.inferenceSelection).toMatchObject({
          ...conductorNativeSelection, reasoningSource: source });
        expect((await activity.getRuntimePlan())?.inferenceSelection).toEqual(conductorNativeSelection);
      }, override);
    });
  it('pins the admitted selection and retains login-stop through reconstruction without settling or claiming cleanup', () => withNativeConductor(async (activity, ctx, activityEnv) => {
    expect(await activity.getRuntimePlan()).toMatchObject({ inferenceSelection: conductorNativeSelection });
    const before = await activity.getBrowserDetail();
    const authFailure = { code: 'PI_LOGIN_REQUIRED', reason: 'rejected', provider: 'openai-codex' };
    expect(await activity.recordConductorPiAuthFailure(1, conductorNativeSelection.profileDigest, authFailure)).toBe(true);
    const cold = new OperatorActivity(ctx, activityEnv);
    expect(await cold.getRuntimePlan()).toMatchObject({ inferenceSelection: conductorNativeSelection, authFailure });
    expect(await cold.getBrowserDetail()).toMatchObject({ inferenceSelection: conductorNativeSelection, authFailure,
      executionStatus: before!.executionStatus, cleanupStatus: before!.cleanupStatus, result: before!.result });
    expect(await cold.operatorGenerationCurrent(1)).toBe(true); // Cleanup authority survives the authentication stop.
    expect(await cold.commitDrive(1, { schemaVersion: 1, status: 'failed', checkpoint: null, result: null }))
      .toMatchObject({ ok: true, state: { status: 'failed' } });
    expect(await cold.getBrowserDetail()).toMatchObject({ authFailure });
  }));
  it('rejects stale generation, foreign provider/profile and arbitrary failure metadata without changing state', () => withNativeConductor(async (activity) => {
    const before = await activity.getBrowserDetail();
    const failure = { code: 'PI_LOGIN_REQUIRED', reason: 'missing', provider: 'openai-codex' };
    for (const [generation, profile, value] of [[2, conductorNativeSelection.profileDigest, failure],
      [1, '8'.repeat(64), failure], [1, conductorNativeSelection.profileDigest, { ...failure, provider: 'anthropic' }],
      [1, conductorNativeSelection.profileDigest, { ...failure, reason: 'arbitrary-provider-message' }]] as const) {
      expect(await activity.recordConductorPiAuthFailure(generation, profile, value)).toBe(false);
      expect(await activity.getBrowserDetail()).toEqual(before);
    }
  }));
});

describe('REQ-OPERATOR-086 AC3: safe owner run metadata', () => {
  const counts = { assessed: 10, merged: 1, notMerged: 2, deferred: 3, unknown: 4 };
  const zeroCounts = { assessed: 0, merged: 0, notMerged: 0, deferred: 0, unknown: 0 };
  const countFields = ['assessed', 'merged', 'notMerged', 'deferred', 'unknown'] as const;
  const ownerKey = 'a'.repeat(64);
  // Reuse the native Activity fixture, seeding retained application metadata only: no SDK execution.
  async function seedApplicationResult(ctx: DurableObjectState, deadline: number, result: unknown,
    status = 'completed', consumed = false) {
    const admission = await ctx.storage.get<{ receipt: Record<string, unknown> }>('admission');
    if (!admission) throw new Error('Fixture admission missing');
    const manifestJson = JSON.stringify({ name: 'Independent Application', version: '1.2.3', application: { controlVersion: 1 } });
    await ctx.storage.put('admission', { ...admission, ownerKey, browserCollectionConsumed: consumed,
      invocationJson: JSON.stringify({ repository: 'acme/updates' }),
      receipt: { ...admission.receipt, intentDigest: 'b'.repeat(64), selection: {
        controlsRevision: 1, manifestJson,
        operator: { operatorId: 'operator', name: 'Independent Application', profile: 'dispatcher', revision: 1,
          policy: { capabilities: ['fetch'], resourceProfileId: null, loggingEnabled: false } },
        installation: { id: 'installation', operatorId: 'operator', revision: 1, enabled: true,
          configurationJson: '{}', releaseId: 'release', policy: { capabilities: ['fetch'], resourceProfileId: null } },
        release: { id: 'release', operatorId: 'operator', applicationVersion: 3, bundleDigest: 'a'.repeat(64), sourceCommit: 'd'.repeat(40) },
      } }, drive: { generation: 1, status, checkpoint: { private: 'PRIVATE_CHECKPOINT' }, result } });
    await ctx.storage.put('dispatcher:lease', { generation: 1, inputDigest: 'b'.repeat(64), artifactDigest: 'a'.repeat(64),
      expiresAt: deadline, hosting: 'application',
      status: status === 'completed' || status === 'failed' ? 'settled' : 'running',
      application: { version: 1, context: null,
        delivery: { token: 'private-delivery', ordinal: 1 },
        ...(status === 'completed' ? { completed: true } : {}) } });
  }

  it.each([{ resultSummary: counts, consumed: false }, { resultSummary: zeroCounts, consumed: true },
    { resultSummary: { ...zeroCounts, assessed: 1024, unknown: 1024 }, consumed: false }])(
    'projects only completed application metadata through cold reconstruction and registry retention: %j', ({ resultSummary, consumed }) =>
      withActivity(async ({ activity, registry, ctx, activityEnv, deadline }) => {
        // Deliberately contradictory legacy rows must neither override nor supply generic counts.
        const result = { resultSummary, body: 'PRIVATE_APPLICATION_RESULT', ...(consumed ? {} : {
          repository: 'unrelated/opaque', results: [{ pullRequest: 1, outcome: 'MERGED' }],
        }) };
        await seedApplicationResult(ctx, deadline, result, 'completed', consumed);
        const saved = await ctx.storage.list();
        const summary = await activity.getBrowserSummary(ownerKey);
        expect(summary).toMatchObject({ version: '1.2.3', resultSummary, executionStatus: 'completed',
          cleanupStatus: 'unknown', collectionStatus: consumed ? 'consumed' : 'ready', attention: !consumed });
        expect(summary).not.toHaveProperty('result');
        expect(summary).not.toHaveProperty('checkpoint');
        expect(JSON.stringify(summary)).not.toContain('PRIVATE_');
        expect(await activity.getBrowserSummary('f'.repeat(64))).toBeNull();
        const cold = new OperatorActivity(ctx, activityEnv);
        expect(await cold.getBrowserSummary(ownerKey)).toEqual(summary);
        expect(await ctx.storage.list()).toEqual(saved);
        if (!summary) throw new Error('Fixture owner summary missing');
        await registry.upsertOwnedActivity(ownerKey, summary);
        const coldRegistry = new OperatorRegistry(ctx, env as ConstructorParameters<typeof OperatorRegistry>[1]);
        expect(await coldRegistry.getOwnedActivity(ownerKey, 'activity')).toEqual(summary);
        expect(await coldRegistry.listOwnedActivityPage(ownerKey, null)).toMatchObject({
          unreadCount: 1, workingCount: 0, items: [summary] });
        expect(await coldRegistry.getOwnedActivity('f'.repeat(64), 'activity')).toBeNull();
        expect((await ctx.storage.get<{ drive: { result: unknown } }>('admission'))!.drive.result).toEqual(result);
      }));

  const invalidMetadata: { name: string; metadata: unknown }[] = [
    { name: 'absent', metadata: undefined }, { name: 'null', metadata: null },
    { name: 'array', metadata: [counts] }, { name: 'string', metadata: 'PRIVATE_METADATA' },
    { name: 'extra field', metadata: { ...counts, private: 'PRIVATE_METADATA' } },
    { name: 'contradictory total', metadata: { ...counts, assessed: 9 } },
    { name: 'assessed over bound', metadata: { ...zeroCounts, assessed: 1025, unknown: 1025 } },
    { name: 'integer overflow', metadata: { ...zeroCounts, assessed: Number.MAX_SAFE_INTEGER + 1,
      merged: Number.MAX_SAFE_INTEGER + 1 } },
    ...countFields.flatMap(field => [
      { name: `missing ${field}`, metadata: Object.fromEntries(Object.entries(counts).filter(([key]) => key !== field)) },
      ...[-1, 0.5, '1', null, true, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1].map(value => ({
        name: `${field} invalid ${String(value)}`, metadata: { ...counts, [field]: value } })),
    ]),
  ];
  it.each(invalidMetadata)('omits $name application metadata without fallback or lifecycle/result changes', ({ metadata }) =>
    withActivity(async ({ activity, ctx, deadline }) => {
      const report = { repository: 'acme/updates', results: [{ pullRequest: 1, outcome: 'MERGED' }],
        body: 'PRIVATE_APPLICATION_RESULT' };
      await seedApplicationResult(ctx, deadline, report);
      const baseline = await activity.getBrowserSummary(ownerKey);
      expect(baseline).not.toHaveProperty('resultSummary');
      const result = metadata === undefined ? report : { ...report, resultSummary: metadata };
      await seedApplicationResult(ctx, deadline, result);
      const saved = await ctx.storage.list();
      expect(await activity.getBrowserSummary(ownerKey)).toEqual(baseline);
      expect(await ctx.storage.list()).toEqual(saved);
    }));

  it.each([null, [], 'PRIVATE_APPLICATION_RESULT', 0])(
    'omits metadata for nonobject application result %j', result => withActivity(async ({ activity, ctx, deadline }) => {
      await seedApplicationResult(ctx, deadline, result);
      const saved = await ctx.storage.list();
      expect(await activity.getBrowserSummary(ownerKey)).not.toHaveProperty('resultSummary');
      expect(await ctx.storage.list()).toEqual(saved);
    }));

  it.each(['running', 'waiting', 'failed', 'cancel-requested', 'unknown'])(
    'does not treat valid metadata as completion or authorization for %s application work', status =>
      withActivity(async ({ activity, ctx, deadline }) => {
        await seedApplicationResult(ctx, deadline, { body: 'PRIVATE_APPLICATION_RESULT' }, status);
        const baseline = await activity.getBrowserSummary(ownerKey);
        await seedApplicationResult(ctx, deadline, { body: 'PRIVATE_APPLICATION_RESULT', resultSummary: counts }, status);
        const saved = await ctx.storage.list();
        expect(await activity.getBrowserSummary(ownerKey)).toEqual(baseline);
        expect(baseline).toMatchObject({ executionStatus: status });
        expect(baseline).not.toHaveProperty('resultSummary');
        expect(await ctx.storage.list()).toEqual(saved);
      }));

  it('projects pinned version and complete outcome quantities without exposing result bodies', () => withActivity(async ({ activity, ctx, deadline }) => {
    const resultSummary = { assessed: 4, merged: 1, notMerged: 1, deferred: 1, unknown: 1 };
    await seedApplicationResult(ctx, deadline, { resultSummary, results: [
      { pullRequest: 1, outcome: 'MERGED', comment: 'PRIVATE_ASSESSMENT' },
      { pullRequest: 2, outcome: 'NOT_MERGED' }, { pullRequest: 3, outcome: 'DEFERRED' },
      { pullRequest: 4, outcome: 'EXECUTION_FAILED' },
    ] });
    const summary = await activity.getBrowserSummary(ownerKey);
    expect(summary).toMatchObject({ version: '1.2.3', executionStatus: 'completed', resultSummary });
    expect(JSON.stringify(summary)).not.toContain('PRIVATE_ASSESSMENT');
    expect(summary).not.toHaveProperty('result');
    expect(await activity.getBrowserSummary('foreign-owner')).toBeNull();
  }));

  it('refreshes a structurally cloned outcome observation without accepting changed owner metadata', () => withActivity(async ({ registry }) => {
    const owner = 'a'.repeat(64);
    const initial = { activityId: 'activity', operatorId: 'operator', executionStatus: 'completed' as const,
      cleanupStatus: 'unknown' as const, collectionStatus: 'ready' as const, attention: true,
      sessionId: null, source: null, updatedAt: Date.now(),
      resultSummary: { assessed: 1, merged: 0, notMerged: 1, deferred: 0, unknown: 0 },
      inferenceSelection: conductorNativeSelection,
      authFailure: { code: 'PI_LOGIN_REQUIRED' as const, reason: 'rejected' as const, provider: 'openai-codex' } };
    await registry.upsertOwnedActivity(owner, initial);
    const observation = await registry.getOwnedActivity(owner, 'activity');
    expect(observation).toEqual(initial);
    await registry.upsertOwnedActivity(owner, { ...initial, cleanupStatus: 'released' }, structuredClone(observation!));
    expect(await registry.getOwnedActivity(owner, 'activity')).toMatchObject({ cleanupStatus: 'released', resultSummary: initial.resultSummary });
    await registry.upsertOwnedActivity(owner, { ...initial, collectionStatus: 'consumed' }, structuredClone(observation!));
    expect(await registry.getOwnedActivity(owner, 'activity')).toMatchObject({ cleanupStatus: 'released', collectionStatus: 'ready' });
    const current = await registry.getOwnedActivity(owner, 'activity');
    await registry.upsertOwnedActivity(owner, { ...initial, resultSummary: { ...initial.resultSummary, merged: 1, notMerged: 0 } });
    await registry.upsertOwnedActivity(owner, { ...initial, collectionStatus: 'consumed' }, structuredClone(current!));
    expect(await registry.getOwnedActivity(owner, 'activity')).toMatchObject({ collectionStatus: 'ready', resultSummary: { merged: 1, notMerged: 0 } });
  }));

  it('does not manufacture outcome counts for missing, foreign or malformed result data', () => withActivity(async ({ activity, ctx }) => {
    const ownerKey = await operatorOwnerKey({ subject: 'owner', email: 'owner@example.test', issuer: 'https://access.example.test', audiences: ['aud'] });
    const admission = await ctx.storage.get<Record<string, unknown>>('admission');
    for (const result of [null, { repository: 'other/repo', results: [] }, { repository: 'acme/updates', results: ['invalid'] }]) {
      await ctx.storage.put('admission', { ...admission, ownerKey, invocationJson: JSON.stringify({ repository: 'acme/updates' }),
        receipt: { ...(admission!.receipt as Record<string, unknown>), manifestJson: JSON.stringify({ name: 'Pinned Dispatcher', version: '<unsafe>' }) },
        drive: { generation: 1, status: 'completed', checkpoint: null, result } });
      const summary = await activity.getBrowserSummary(ownerKey);
      expect(summary).not.toHaveProperty('resultSummary');
      expect(summary).not.toHaveProperty('version');
    }
  }));
});

describe('REQ-OPERATOR-003: instrumented activity state outcomes', () => {
  it('REQ-OPERATOR-027: projects only trusted pinned name and allowlisted admitted task coordinates', async () => withActivity(async ({ activity, ctx }) => {
    const admission = await ctx.storage.get<{ receipt: Record<string, unknown> }>('admission');
    expect(admission).toBeTruthy();
    const ownerKey = await operatorOwnerKey({ subject: 'owner', email: 'owner@example.test',
      issuer: 'https://access.example.test', audiences: ['account-audience'] });
    await ctx.storage.put('admission', { ...admission, ownerKey, boundary: { repositoryId: 123, pullRequest: 42,
      contextDigest: 'd'.repeat(64), session: { bucket: 'owner-bucket', sessionId: 'session-1', generation: 1 } },
      receipt: { ...admission!.receipt, manifestJson: JSON.stringify({ name: 'Trusted Reviewer' }) },
      invocationJson: JSON.stringify({ schemaVersion: 1, interfaceVersion: 1,
        consumerId: 'boundary-reviews', input: { context: { repositoryId: 123, pullRequest: 42,
          head: 'a'.repeat(40), base: 'b'.repeat(40), mergeBase: 'c'.repeat(40) } },
        source: { kind: 'session', reference: 'owner/repo' }, accessToken: 'secret-token', notes: 'private notes' }),
      drive: { generation: 1, status: 'waiting', checkpoint: { stage: 'checking' },
        result: { privateReport: 'private report bytes' } } });
    const detail = await activity.getBrowserDetail();
    expect(detail).toMatchObject({ operatorName: 'Trusted Reviewer', context: 'owner/repo · PR #42',
      progress: 'checking' });
    expect(JSON.stringify(detail)).not.toContain('secret-token');
    expect(JSON.stringify(detail)).not.toContain('private notes');
    const readSummary = (key: string) => (activity as unknown as {
      getBrowserSummary: (ownerKey: string) => Promise<unknown> }).getBrowserSummary(key);
    const historical = await readSummary(ownerKey);
    expect(historical).toMatchObject({ operatorName: 'Trusted Reviewer', context: 'owner/repo · PR #42' });
    expect(JSON.stringify(historical)).not.toContain('secret-token');
    expect(JSON.stringify(historical)).not.toContain('private notes');
    expect(JSON.stringify(historical)).not.toContain('private report bytes');
    expect(historical).not.toHaveProperty('checkpoint');
    expect(historical).not.toHaveProperty('result');
    expect(await readSummary('f'.repeat(64))).toBeNull();
    const longRepository = `${'a'.repeat(128)}/${'b'.repeat(127)}`;
    const currentAdmission = await ctx.storage.get<Record<string, unknown>>('admission');
    await ctx.storage.put('admission', { ...currentAdmission!,
      invocationJson: JSON.stringify({ input: { context: { repositoryId: 123, pullRequest: 42 } },
        source: { kind: 'session', reference: longRepository } }) });
    const longDetail = await activity.getBrowserDetail();
    expect(longDetail?.context?.length).toBeLessThanOrEqual(256);
    expect(longDetail?.context).toContain('PR #42');
    const unowned = await ctx.storage.get<Record<string, unknown>>('admission');
    await ctx.storage.put('admission', { ...unowned, ownerKey: undefined });
    expect(await readSummary(ownerKey)).toBeNull();
  }));

  it('REQ-OPERATOR-085: owner detail refreshes the report without inventing release or another admission', () => withActivity(async ({ activity, registry, ctx, deadline }) => {
    const ownerKey = await operatorOwnerKey({ subject: 'owner', email: 'owner@example.test',
      issuer: 'https://access.example.test', audiences: ['account-audience'] });
    const admission = await ctx.storage.get<{ receipt: Record<string, unknown> }>('admission');
    if (!admission) throw new Error('Fixture admission missing');
    const artifactDigest = 'a'.repeat(64);
    const inputDigest = 'b'.repeat(64);
    const assessment = { readOnly: true, observedHead: 'c'.repeat(40),
      assessment: { classification: 'unknown', reasons: ['No verified compatibility declaration'] } };
    // Retained completed management metadata only: no Loader, SDK admission or provider work.
    await ctx.storage.put('admission', { ...admission, ownerKey, browserCollectionConsumed: false,
      receipt: { ...admission.receipt, intentDigest: inputDigest, selection: {
        controlsRevision: 1, manifestJson: JSON.stringify({ name: 'Dispatcher' }),
        operator: { operatorId: 'operator', name: 'Dispatcher', profile: 'dispatcher', revision: 1,
          policy: { capabilities: ['fetch'], resourceProfileId: null, loggingEnabled: false } },
        installation: { id: 'installation', operatorId: 'operator', revision: 1, enabled: true,
          configurationJson: '{}', releaseId: 'release', policy: { capabilities: ['fetch'], resourceProfileId: null } },
        release: { id: 'release', operatorId: 'operator', bundleDigest: artifactDigest, sourceCommit: 'd'.repeat(40) },
      } }, drive: { generation: 1, status: 'completed', checkpoint: null, result: assessment } });
    await ctx.storage.put('dispatcher:lease', { generation: 1, inputDigest, artifactDigest,
      expiresAt: deadline, hosting: 'application', status: 'settled',
      application: { completed: true, version: 1, delivery: { token: 'private', ordinal: 1 } } });
    const stale = { activityId: 'activity', operatorId: 'operator', executionStatus: 'completed' as const,
      cleanupStatus: 'pending' as const, collectionStatus: 'ready' as const, attention: true,
      sessionId: null, source: null, updatedAt: Date.now() };
    await registry.upsertOwnedActivity(ownerKey, stale);
    const before = await registry.listOwnedActivityPage(ownerKey, null);
    expect(before).toMatchObject({ latestSequence: 1, unreadCount: 1, workingCount: 0,
      items: [{ activityId: 'activity', cleanupStatus: 'pending', collectionStatus: 'ready' }] });
    expect(await registry.getOwnedActivity(ownerKey, 'activity')).toMatchObject({ activityId: 'activity' });

    const detail = await activity.getBrowserDetail();
    expect(detail).toMatchObject({ activityId: 'activity', executionStatus: 'completed', cleanupStatus: 'unknown',
      cleanupEvidence: 'shared-flue-no-release-ack', collectionStatus: 'ready', result: assessment });
    expect(detail).not.toHaveProperty('sdkCleanupReleased');
    const resultBytes = JSON.stringify(detail!.result);
    const refreshed = await registry.listOwnedActivityPage(ownerKey, null);
    expect(refreshed).toMatchObject({ latestSequence: before.latestSequence, unreadCount: before.unreadCount,
      workingCount: before.workingCount, nextCursor: before.nextCursor,
      items: [{ activityId: 'activity', executionStatus: 'completed', cleanupStatus: 'unknown',
        cleanupEvidence: 'shared-flue-no-release-ack', collectionStatus: 'ready' }] });
    expect(refreshed.items[0]).not.toHaveProperty('result');
    expect(refreshed.items[0]).not.toHaveProperty('sdkCleanupReleased');
    expect(await registry.acknowledgeOwnedActivities(ownerKey, before.latestSequence)).toEqual({ unreadCount: 0 });

    // Explicit collection, not the detail GET, consumes the result and preserves unknown cleanup.
    await registry.upsertOwnedActivity(ownerKey, stale);
    const collected = await activity.collectBrowserResult();
    expect(collected).toMatchObject({ ok: true, detail: { cleanupStatus: 'unknown',
      executionStatus: 'completed', collectionStatus: 'consumed', result: assessment } });
    if (!collected.ok) throw new Error('Retained result was not collected');
    expect(collected.detail).not.toHaveProperty('sdkCleanupReleased');
    expect(JSON.stringify(collected.detail.result)).toBe(resultBytes);
    expect(await registry.listOwnedActivityPage(ownerKey, null)).toMatchObject({ latestSequence: before.latestSequence,
      unreadCount: 0, workingCount: 0, items: [{ activityId: 'activity', cleanupStatus: 'unknown', collectionStatus: 'consumed' }] });

    // A stale summary cannot imply unobserved physical cleanup.
    await registry.upsertOwnedActivity(ownerKey, { ...stale, collectionStatus: 'consumed', attention: false });
    expect(await activity.getBrowserDetail()).toMatchObject({ executionStatus: 'completed', cleanupStatus: 'unknown',
      collectionStatus: 'consumed', result: assessment });
    expect(await registry.listOwnedActivityPage(ownerKey, null)).toMatchObject({ latestSequence: before.latestSequence,
      unreadCount: 0, workingCount: 0, nextCursor: before.nextCursor,
      items: [{ activityId: 'activity', cleanupStatus: 'unknown', collectionStatus: 'consumed' }] });
    expect(JSON.stringify((await activity.getBrowserDetail())!.result)).toBe(resultBytes);
    expect(await activity.beginDrive()).toEqual({ ok: false, reason: 'drive-settled' });
    expect(await activity.getBrowserSummary('f'.repeat(64))).toBeNull();
    expect(await registry.getOwnedActivity('f'.repeat(64), 'activity')).toBeNull();
    // An unbound or missing application lease cannot establish the hosting model for this result.
    const lease = await ctx.storage.get<Record<string, unknown>>('dispatcher:lease');
    await ctx.storage.put('dispatcher:lease', { ...lease, generation: 2 });
    expect(await activity.getBrowserSummary(ownerKey)).not.toHaveProperty('cleanupEvidence');
    await ctx.storage.delete('dispatcher:lease');
    const legacy = await activity.getBrowserDetail();
    expect(legacy).toMatchObject({ cleanupStatus: 'unknown', result: assessment });
    expect(legacy).not.toHaveProperty('cleanupEvidence');
  }));

  it.each([
    ['ownership read', 'collection'], ['refresh write', 'collection'],
    ['ownership read', 'completion'], ['refresh write', 'completion'],
    ['ownership read', 'cancellation'], ['refresh write', 'cancellation'],
  ] as const)('REQ-OPERATOR-085: delayed %s cannot regress concurrent %s', (boundary, transition) =>
    withActivity(async ({ activity, registry, ctx, deadline }) => {
      // Instrumented retained metadata, not a generated SDK execution. Freeze time so
      // concurrent publications share a timestamp; wall-clock ordering is not proof.
      const now = Date.now();
      const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
      let release!: () => void;
      let entered!: () => void;
      const paused = new Promise<void>(resolve => { entered = resolve; });
      const resumed = new Promise<void>(resolve => { release = resolve; });
      let restoreBoundary: (() => void) | undefined;
      let detailRead: ReturnType<typeof activity.getBrowserDetail> | undefined;
      try {
        const ownerKey = await operatorOwnerKey({ subject: 'owner', email: 'owner@example.test',
          issuer: 'https://access.example.test', audiences: ['account-audience'] });
        const admission = await ctx.storage.get<{ receipt: Record<string, unknown> }>('admission');
        if (!admission) throw new Error('Fixture admission missing');
        const assessment = { readOnly: true, observedHead: 'c'.repeat(40) };
        const initiallyCompleted = transition === 'collection';
        await ctx.storage.put('admission', { ...admission, ownerKey, updatedAt: now,
          browserCollectionConsumed: false,
          receipt: { ...admission.receipt, intentDigest: 'b'.repeat(64), selection: {
            controlsRevision: 1, manifestJson: JSON.stringify({ name: 'Dispatcher' }),
            operator: { operatorId: 'operator', name: 'Dispatcher', profile: 'dispatcher', revision: 1,
              policy: { capabilities: ['fetch'], resourceProfileId: null, loggingEnabled: false } },
            installation: { id: 'installation', operatorId: 'operator', revision: 1, enabled: true,
              configurationJson: '{}', releaseId: 'release', policy: { capabilities: ['fetch'], resourceProfileId: null } },
            release: { id: 'release', operatorId: 'operator', bundleDigest: 'a'.repeat(64), sourceCommit: 'd'.repeat(40) },
          } }, drive: { generation: 1, status: initiallyCompleted ? 'completed' : 'running',
            checkpoint: null, result: initiallyCompleted ? assessment : null } });
        await ctx.storage.put('dispatcher:lease', { generation: 1, inputDigest: 'b'.repeat(64),
          artifactDigest: 'a'.repeat(64), expiresAt: deadline, hosting: 'application',
          application: { version: 1, delivery: { token: 'private', ordinal: 1 }, completed: initiallyCompleted },
          status: initiallyCompleted ? 'settled' : 'running' });
        const initial = await activity.getBrowserSummary(ownerKey);
        if (!initial) throw new Error('Fixture owner summary missing');
        await registry.upsertOwnedActivity(ownerKey, { ...initial, cleanupStatus: 'unknown' });
        const before = await registry.listOwnedActivityPage(ownerKey, null);
        expect(before).toMatchObject({ latestSequence: 1, unreadCount: 1,
          workingCount: initiallyCompleted ? 0 : 1 });

        // Delay public Registry transport, not private Activity methods. Cover both
        // a returned ownership snapshot and a refresh queued before its transaction.
        if (boundary === 'ownership read') {
          const read = registry.getOwnedActivity.bind(registry);
          const delayed = vi.spyOn(registry, 'getOwnedActivity').mockImplementationOnce(async (...args) => {
            const value = await read(...args);
            entered(); await resumed;
            return value;
          });
          restoreBoundary = () => delayed.mockRestore();
        } else {
          const write = registry.upsertOwnedActivity.bind(registry);
          const delayed = vi.spyOn(registry, 'upsertOwnedActivity').mockImplementationOnce(async (...args) => {
            entered(); await resumed;
            return write(...args);
          });
          restoreBoundary = () => delayed.mockRestore();
        }
        detailRead = activity.getBrowserDetail();
        await Promise.race([paused, detailRead.then(() => { throw new Error('Detail did not reach the delayed boundary'); })]);
        if (transition === 'collection') {
          expect(await activity.collectBrowserResult()).toMatchObject({ ok: true,
            detail: { collectionStatus: 'consumed', result: assessment } });
        } else if (transition === 'completion') {
          // Simulate the winning application commit while this metadata read is paused.
          // The private continuation, not generic commitDrive, publishes this pair.
          const record = await ctx.storage.get<Record<string, unknown>>('admission');
          const lease = await ctx.storage.get<{ application: Record<string, unknown> }>('dispatcher:lease');
          await ctx.storage.put({ admission: { ...record, browserCollectionConsumed: true,
            drive: { generation: 1, status: 'completed', checkpoint: null, result: assessment } },
            'dispatcher:lease': { ...lease, status: 'settled', application: { ...lease!.application, completed: true } } });
          await registry.upsertOwnedActivity(ownerKey, (await activity.getBrowserSummary(ownerKey))!);
        } else {
          expect(await activity.cancelDrive()).toMatchObject({ ok: true });
        }
        const published = await registry.listOwnedActivityPage(ownerKey, null);
        const executionStatus = transition === 'cancellation' ? 'cancel-requested' : 'completed';
        const collectionStatus = transition === 'cancellation' ? 'unavailable' : 'consumed';
        expect(published).toMatchObject({ latestSequence: before.latestSequence, unreadCount: before.unreadCount,
          workingCount: transition === 'cancellation' ? 1 : 0,
          items: [{ activityId: 'activity', executionStatus, collectionStatus,
            cleanupStatus: transition === 'cancellation' ? 'stopping' : 'unknown', attention: false, updatedAt: now }] });
        release(); await detailRead;
        expect(await registry.listOwnedActivityPage(ownerKey, null)).toEqual(published);
        expect(await activity.getBrowserDetail()).toMatchObject({ executionStatus, collectionStatus,
          result: transition === 'cancellation' ? null : assessment });
      } finally {
        release();
        await detailRead?.catch(() => {});
        restoreBoundary?.();
        clock.mockRestore();
      }
    }));

  it('REQ-OPERATOR-027: counts still-working activities after their historical rows leave the 100-entry index', async () => withActivity(async ({ registry }) => {
    const owner = 'c'.repeat(64);
    const base = { operatorId: 'reviewer', executionStatus: 'running' as const, cleanupStatus: 'pending' as const,
      collectionStatus: 'unavailable' as const, attention: false, sessionId: null, source: null, updatedAt: Date.now() };
    await registry.upsertOwnedActivity(owner, { ...base, activityId: 'older-still-working' });
    for (let i = 1; i <= 100; i++) await registry.upsertOwnedActivity(owner,
      { ...base, activityId: `finished-${i}`, executionStatus: 'completed' });
    expect((await registry.listOwnedActivityPage(owner, null)).workingCount).toBe(1);
    await registry.upsertOwnedActivity(owner,
      { ...base, activityId: 'older-still-working', executionStatus: 'completed' });
    expect((await registry.listOwnedActivityPage(owner, null)).workingCount).toBe(0);
  }));

  it('REQ-OPERATOR-027: recovers persisted working count beyond 1,000 historical summaries', async () => withActivity(async ({ registry, ctx }) => {
    const owner = 'f'.repeat(64);
    const base = { operatorId: 'reviewer', executionStatus: 'completed' as const, cleanupStatus: 'stopped' as const,
      collectionStatus: 'ready' as const, attention: false, sessionId: null, source: null, updatedAt: Date.now() };
    for (let start = 0; start <= 1000; start += 100) {
      const saved = Object.fromEntries(Array.from({ length: Math.min(100, 1001 - start) }, (_, offset) => {
        const i = start + offset;
        return [`owner-activity:${owner}:past-${i}`, { ...base, activityId: `past-${i}`,
          executionStatus: i === 0 || i === 1000 ? 'running' : 'completed' }];
      }));
      await ctx.storage.put(saved);
    }
    await registry.upsertOwnedActivity(owner, { ...base, activityId: 'new-activity', executionStatus: 'running' });
    expect((await registry.listOwnedActivityPage(owner, null)).workingCount).toBe(3);
    await registry.upsertOwnedActivity(owner, { ...base, activityId: 'past-0' });
    expect((await registry.listOwnedActivityPage(owner, null)).workingCount).toBe(2);
  }));

  it('REQ-OPERATOR-027: retains at most 20 browsable summaries per operator without discarding owned results', async () => withActivity(async ({ registry }) => {
    const owner = 'e'.repeat(64);
    const base = { executionStatus: 'completed' as const, cleanupStatus: 'stopped' as const,
      collectionStatus: 'ready' as const, attention: false, sessionId: null, source: null, updatedAt: Date.now() };
    for (let i = 1; i <= 26; i++) await registry.upsertOwnedActivity(owner, { ...base,
      activityId: `alpha-${i}`, operatorId: 'alpha' });
    for (let i = 1; i <= 22; i++) await registry.upsertOwnedActivity(owner, { ...base,
      activityId: `beta-${i}`, operatorId: 'beta' });
    const browsable = await registry.listOwnedActivities(owner);
    expect(browsable.filter(item => item.operatorId === 'alpha')).toHaveLength(20);
    expect(browsable.filter(item => item.operatorId === 'beta')).toHaveLength(20);
    expect(await registry.getOwnedActivity(owner, 'alpha-1')).toMatchObject({ activityId: 'alpha-1' });
  }));

  it('REQ-OPERATOR-059: counts only new admissions, resets through the observed revision and preserves later arrivals', async () => withActivity(async ({ registry }) => {
    const owner = 'd'.repeat(64);
    const base = { operatorId: 'reviewer', executionStatus: 'running' as const, cleanupStatus: 'pending' as const,
      collectionStatus: 'unavailable' as const, attention: false, sessionId: null, source: null, updatedAt: Date.now() };
    await registry.upsertOwnedActivity(owner, { ...base, activityId: 'new-1' });
    const first = await registry.listOwnedActivityPage(owner, null);
    expect(first).toMatchObject({ unreadCount: 1, latestSequence: 1 });
    await registry.upsertOwnedActivity(owner, { ...base, activityId: 'new-1', executionStatus: 'completed' });
    await registry.upsertOwnedActivity(owner, { ...base, activityId: 'new-2' });
    expect(await registry.acknowledgeOwnedActivities(owner, first.latestSequence)).toEqual({ unreadCount: 1 });
    expect(await registry.acknowledgeOwnedActivities(owner, 999)).toEqual({ unreadCount: 0 });
    await registry.upsertOwnedActivity(owner, { ...base, activityId: 'new-3' });
    expect((await registry.listOwnedActivityPage(owner, null)).unreadCount).toBe(1);
    expect(await registry.acknowledgeOwnedActivities('a'.repeat(64), 999)).toEqual({ unreadCount: 0 });
    expect((await registry.listOwnedActivityPage(owner, null)).unreadCount).toBe(1);
  }));

  it('REQ-OPERATOR-059: does not acknowledge an admission arriving during page construction', async () => withActivity(async ({ registry }) => {
    const owner = '7'.repeat(64);
    const base = { operatorId: 'reviewer', executionStatus: 'running' as const, cleanupStatus: 'pending' as const,
      collectionStatus: 'unavailable' as const, attention: false, sessionId: null, source: null, updatedAt: Date.now() };
    await registry.upsertOwnedActivity(owner, { ...base, activityId: 'before' });
    const originalList = registry.listOwnedActivities.bind(registry);
    registry.listOwnedActivities = async (key) => {
      const items = await originalList(key);
      await registry.upsertOwnedActivity(owner, { ...base, activityId: 'during' });
      return items;
    };
    const page = await registry.listOwnedActivityPage(owner, null);
    expect(page.items.map(item => item.activityId)).toEqual(['before']);
    expect(page.latestSequence).toBe(1);
    expect(await registry.acknowledgeOwnedActivities(owner, page.latestSequence)).toEqual({ unreadCount: 1 });
  }));

  it('REQ-OPERATOR-027: retains only 20 per operator and pages by last seen ID across a new arrival and status update', async () => withActivity(async ({ registry }) => {
    const owner = 'a'.repeat(64);
    const base = { operatorId: 'reviewer', executionStatus: 'running' as const, cleanupStatus: 'pending' as const,
      collectionStatus: 'unavailable' as const, attention: false, sessionId: null, source: null, updatedAt: Date.now() };
    for (let i = 1; i <= 103; i++) await registry.upsertOwnedActivity(owner, { ...base, activityId: `run-${i}` });
    const page = await registry.listOwnedActivityPage(owner, null);
    expect(page.items.map(item => item.activityId)).toEqual(['run-103', 'run-102', 'run-101', 'run-100', 'run-99']);
    expect(page.workingCount).toBe(103);
    await registry.upsertOwnedActivity(owner, { ...base, activityId: 'run-102', executionStatus: 'completed' });
    await registry.upsertOwnedActivity(owner, { ...base, activityId: 'run-98', executionStatus: 'completed' });
    await registry.upsertOwnedActivity(owner, { ...base, activityId: 'run-104' });
    const older = await registry.listOwnedActivityPage(owner, page.nextCursor);
    expect(older.items.map(item => item.activityId)).toEqual(['run-98', 'run-97', 'run-96', 'run-95', 'run-94']);
    expect(older.workingCount).toBe(102);
    let cursor = older.nextCursor;
    let last = older;
    while (cursor) { last = await registry.listOwnedActivityPage(owner, cursor); cursor = last.nextCursor; }
    expect(last.items.at(-1)?.activityId).toBe('run-85');
    await registry.upsertOwnedActivity('b'.repeat(64), { ...base, activityId: 'other-owner' });
    expect((await registry.listOwnedActivityPage('b'.repeat(64), null)).items.map(item => item.activityId)).toEqual(['other-owner']);
    await expect(registry.listOwnedActivityPage('b'.repeat(64), page.nextCursor)).rejects.toThrow('Activity history changed');
    await expect(registry.listOwnedActivityPage(owner, 'run-4')).rejects.toThrow('Activity history changed');
  }));

  it('exposes the production activity namespace and reconstructs a safe empty projection', async () => {
    const namespace = (env as unknown as { OPERATOR_ACTIVITY: DurableObjectNamespace<OperatorActivity> }).OPERATOR_ACTIVITY;
    expect(namespace).toBeDefined();
    expect(await namespace.getByName(`binding-${crypto.randomUUID()}`).getExecutionContext()).toBeNull();
  });

  it('preserves checkpoint identity across waiting and rejects stale completion', () => withActivity(async ({ activity, registry, token }) => {
    expect(await activity.getAdmission()).toMatchObject({ phase: 'queued', receipt: { activityId: 'activity' } });
    expect(await activity.start(token)).toEqual({ ok: false, reason: 'already-started' });
    expect(await activity.beginDrive()).toMatchObject({ ok: true, state: { generation: 1, checkpoint: null } });
    expect(await activity.beginDrive()).toEqual({ ok: false, reason: 'drive-active' });
    expect(await activity.commitDrive(1, update)).toMatchObject({ ok: true, state: { status: 'waiting' } });
    expect(await activity.beginDrive()).toMatchObject({ ok: true, state: { generation: 2, checkpoint: { step: 1 } } });
    expect(await activity.getCurrentDriveCheckpointJson(1)).toBeNull();
    expect(await activity.getCurrentDriveCheckpointJson(2)).toBe(JSON.stringify({ step: 1 }));
    expect(await activity.commitDrive(1, update)).toEqual({ ok: false, reason: 'stale-drive' });
    expect(await activity.commitDrive(2, { ...update, status: 'completed', result: 'done' }))
      .toMatchObject({ ok: true, state: { status: 'completed', result: 'done' } });
    expect(await activity.beginDrive()).toEqual({ ok: false, reason: 'drive-settled' });
    expect(await activity.getCurrentDriveCheckpointJson(2)).toBeNull();
    expect(await activity.cancelDrive()).toEqual({ ok: false, reason: 'drive-settled' });
    expect(await registry.getReceipt('activity')).toMatchObject({ ok: true, value: { artifactDigest: 'a'.repeat(64) } });
  }));

  it('fences interrupted work and rejects stale interruptions and late results', () => withActivity(async ({ activity }) => {
    await activity.beginDrive();
    expect(await activity.interruptDrive(5)).toEqual({ ok: false, reason: 'stale-drive' });
    expect(await activity.interruptDrive(1)).toMatchObject({ ok: true, state: { generation: 2, status: 'unknown' } });
    expect(await activity.commitDrive(1, update)).toEqual({ ok: false, reason: 'stale-drive' });
    expect(await activity.beginDrive()).toEqual({ ok: false, reason: 'drive-settled' });
  }));

  it('fences a failed request-attached runtime before code loading and never replays it', () => withActivity(async ({ activity }) => {
    expect(await activity.fenceRuntimeFailure()).toMatchObject({ ok: true, state: { generation: 1, status: 'unknown' } });
    expect(await activity.beginDrive()).toEqual({ ok: false, reason: 'drive-settled' });
  }));

  it('cancellation fences execution without claiming stopped compute', () => withActivity(async ({ activity }) => {
    await activity.beginDrive();
    expect(await activity.cancelDrive()).toMatchObject({ ok: true, state: { generation: 2, status: 'cancel-requested' } });
    expect(await activity.commitDrive(1, update)).toEqual({ ok: false, reason: 'stale-drive' });
  }));

  it('REQ-OPERATOR-016/104: never-started Dispatcher cancellation is confirmed across repeats and cold reconstruction without compute', () => withActivity(async ({ activity, ctx, activityEnv, registry }) => {
    const ownerKey = await operatorOwnerKey({ subject: 'owner', email: 'owner@example.test',
      issuer: 'https://access.example.test', audiences: ['aud'] });
    const admission = await ctx.storage.get<{ receipt: Record<string, unknown> }>('admission');
    if (!admission) throw new Error('Missing fixture admission');
    await ctx.storage.put('admission', { ...admission, ownerKey, receipt: { ...admission.receipt, selection: {
      controlsRevision: 1, manifestJson: JSON.stringify({ name: 'Dispatcher', intentVersion: '4' }),
      operator: { operatorId: 'operator', profile: 'dispatcher', revision: 1,
        policy: { capabilities: ['fetch'], resourceProfileId: null, loggingEnabled: false } },
      installation: { id: 'installation', revision: 1, enabled: true,
        policy: { capabilities: ['fetch'], resourceProfileId: null }, configurationJson: '{}', releaseId: 'release' },
      release: { id: 'release', bundleDigest: 'a'.repeat(64), intentVersion: '4' },
    } } });
    expect(await activity.getDispatcherDiagnostics(ownerKey)).toMatchObject({
      parent: { driveGeneration: null, lease: null }, sdk: { status: 'unavailable', reason: 'unbound' },
    });
    const first = await activity.cancelDrive();
    expect(first).toMatchObject({ ok: true, state: { generation: 1, status: 'cancel-requested' } });
    // Intentional durable proof contract: fencing generation zero, not merely an
    // absent lease, establishes that this cancellation never acquired runtime.
    const proof = (await ctx.storage.get<{ diagnosticFence: unknown }>('admission'))!.diagnosticFence;
    expect(proof).toEqual({ generation: 0, timestamp: expect.any(Number),
      boundary: 'fence', code: 'cancelled', uncertain: false });
    const acknowledged = await activity.getBrowserSummary(ownerKey);
    expect(acknowledged).toMatchObject({ activityId: 'activity', executionStatus: 'cancel-requested',
      cleanupStatus: 'stopped', collectionStatus: 'unavailable', sessionId: null, source: null });
    expect(await activity.getBrowserDetail()).toMatchObject({ cleanupStatus: 'stopped', checkpoint: null, result: null });
    const cold = new OperatorActivity(ctx, activityEnv);
    expect(await cold.cancelDrive()).toEqual(first);
    expect(await cold.getBrowserSummary(ownerKey)).toEqual(acknowledged);
    expect((await ctx.storage.get<{ diagnosticFence: unknown }>('admission'))!.diagnosticFence).toEqual(proof);
    expect(await cold.cancelDrive()).toEqual(first);
    expect(await cold.getBrowserSummary(ownerKey)).toEqual(acknowledged);
    expect((await ctx.storage.get<{ diagnosticFence: unknown }>('admission'))!.diagnosticFence).toEqual(proof);
    expect(await registry.getOwnedActivity(ownerKey, 'activity')).toMatchObject({ cleanupStatus: 'stopped' });
    expect(await cold.getDispatcherDiagnostics(ownerKey)).toMatchObject({
      parent: { driveGeneration: 1, lease: null }, sdk: { status: 'unavailable', reason: 'unbound' },
    });
    expect(await cold.beginDrive()).toEqual({ ok: false, reason: 'drive-settled' });
    expect(await cold.start('s'.repeat(43))).toEqual({ ok: false, reason: 'already-started' });
    expect(await cold.commitDrive(1, update)).toEqual({ ok: false, reason: 'invalid-update' });
    expect(await cold.getBrowserSummary(ownerKey)).toEqual(acknowledged);
    expect((await ctx.storage.get<{ diagnosticFence: unknown }>('admission'))!.diagnosticFence).toEqual(proof);
  }));

  it.each(['begun', 'unknown', 'conductor', 'resource-profile', 'missing-proof', 'mismatched-proof'] as const)(
    'REQ-OPERATOR-104: absent SDK lease does not prove stopped compute for %s', scenario => withActivity(async ({ activity, ctx, activityEnv }) => {
      const admission = await ctx.storage.get<{ receipt: Record<string, unknown> }>('admission');
      if (!admission) throw new Error('Missing fixture admission');
      await ctx.storage.put('admission', { ...admission, receipt: { ...admission.receipt, selection: {
        operator: { profile: scenario === 'conductor' ? 'conductor' : 'dispatcher', policy: { loggingEnabled: false } },
        installation: { policy: { resourceProfileId: scenario === 'resource-profile' ? 'owned-session-profile' : null } },
        release: { bundleDigest: 'a'.repeat(64) }, manifestJson: '{}',
      } } });
      if (scenario === 'begun') await activity.beginDrive();
      if (scenario === 'unknown') await activity.fenceRuntimeFailure();
      else await activity.cancelDrive();
      if (scenario === 'missing-proof' || scenario === 'mismatched-proof') {
        const fenced = await ctx.storage.get<Record<string, unknown> & { diagnosticFence?: Record<string, unknown> }>('admission');
        await ctx.storage.put('admission', { ...fenced, diagnosticFence: scenario === 'missing-proof'
          ? undefined : { ...fenced?.diagnosticFence, generation: 1 } });
      }
      const cold = new OperatorActivity(ctx, activityEnv);
      expect((await cold.getBrowserDetail())?.cleanupStatus).not.toMatch(/^(stopped|released)$/);
      expect(await cold.cancelDrive()).toEqual({ ok: false, reason: 'drive-settled' });
      expect(await cold.beginDrive()).toEqual({ ok: false, reason: 'drive-settled' });
    }));

  it('durably owns one immutable session request while allowing status reconciliation', () => withActivity(async ({ activity }) => {
    const session = ownedSessionFixture();
    expect(await activity.saveOwnedSession(session)).toEqual({ ok: true });
    expect(await activity.getOwnedSession()).toEqual(session);
    expect(await activity.saveOwnedSession({ ...session, status: 'configuring' })).toEqual({ ok: true });
    expect(await activity.saveOwnedSession({ ...session, requestId: 'different' })).toEqual({ ok: false, reason: 'conflict' });
    expect(await activity.getOwnedSession()).toMatchObject({ requestId: 'request-1', status: 'configuring' });
  }));

  it.each(['reserved', 'configuring', 'configured', 'starting', 'ready'] as const)(
    'permits an owned-session stop from %s without accepting new work', status => withActivity(async ({ activity }) => {
      const session = ownedSessionFixture();
      expect(await activity.saveOwnedSession(session)).toMatchObject({ ok: true });
      const before = ['configuring', 'configured', 'starting', 'ready'] as const;
      for (const step of before) {
        if (status === 'reserved' || before.indexOf(step) > before.indexOf(status as typeof before[number])) break;
        expect(await activity.saveOwnedSession({ ...session, status: step })).toMatchObject({ ok: true });
      }
      expect(await activity.saveOwnedSession({ ...session, status: 'stopping' })).toMatchObject({ ok: true });
      expect(await activity.saveOwnedSession({ ...session, status: 'stopped' })).toMatchObject({ ok: true });
      expect((await activity.getOwnedSession())?.status).toBe('stopped');
      expect(await activity.saveOwnedSession({ ...session, status: 'starting' })).toMatchObject({ ok: false });
    }),
  );

  it('accepts cleanup-only unknown → stopping → stopped for the same owned session', () => withActivity(async ({ activity }) => {
    const session = ownedSessionFixture();
    expect(await activity.saveOwnedSession(session)).toMatchObject({ ok: true });
    expect(await activity.saveOwnedSession({ ...session, status: 'configuring' })).toMatchObject({ ok: true });
    expect(await activity.saveOwnedSession({ ...session, status: 'unknown' })).toMatchObject({ ok: true });
    expect(await activity.saveOwnedSession({ ...session, status: 'stopping' })).toMatchObject({ ok: true });
    expect(await activity.saveOwnedSession({ ...session, status: 'stopped' })).toMatchObject({ ok: true });
    expect(await activity.saveOwnedSession({ ...session, status: 'starting' })).toMatchObject({ ok: false });
  }));

  it('accepts cleanup-only unknown → stopping → stopped for the same owned session', () => withActivity(async ({ activity }) => {
    const session = ownedSessionFixture();
    expect(await activity.saveOwnedSession(session)).toMatchObject({ ok: true });
    expect(await activity.saveOwnedSession({ ...session, status: 'configuring' })).toMatchObject({ ok: true });
    expect(await activity.saveOwnedSession({ ...session, status: 'unknown' })).toMatchObject({ ok: true });
    expect(await activity.saveOwnedSession({ ...session, status: 'stopping' })).toMatchObject({ ok: true });
    expect(await activity.saveOwnedSession({ ...session, status: 'stopped' })).toMatchObject({ ok: true });
    expect(await activity.saveOwnedSession({ ...session, status: 'starting' })).toMatchObject({ ok: false });
  }));

  it('rejects non-JSON, incompatible and oversized checkpoints without losing the current drive', () => withActivity(async ({ activity }) => {
    await activity.beginDrive();
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    for (const invalid of [undefined, cycle, { ...update, checkpoint: 1n },
      { ...update, schemaVersion: 2 }, { ...update, checkpoint: 'x'.repeat(65537) }]) {
      expect(await activity.commitDrive(1, invalid)).toEqual({ ok: false, reason: 'invalid-update' });
    }
    expect(await activity.commitDrive(1, { ...update, status: 'failed', result: { reason: 'fixture' } }))
      .toMatchObject({ ok: true, state: { status: 'failed' } });
  }));

  it('persists protected parent identity without exposing credentials and permits same-owner reauthentication', () => withActivity(async ({ ctx, activityEnv }) => {
    const claims: VerifiedHumanAccessClaims = { subject: 'owner', email: 'owner@example.test',
      issuer: 'https://activity-reauth.cloudflareaccess.com', audiences: ['audience'], issuedAt: Math.floor(Date.now() / 1000) - 10,
      expiresAt: Math.floor(Date.now() / 1000) + 300 };
    const encryption = { ENCRYPTION_KEY: btoa('a'.repeat(32)) };
    const context = await createOperatorExecutionContext({ activityId: 'activity', operatorId: 'operator',
      artifactDigest: 'a'.repeat(64), policyDigest: 'b'.repeat(64), human: claims, accessJwt: 'private.jwt' }, encryption);
    const secured = new OperatorActivity(ctx, { ...activityEnv, ...encryption });
    const intentDigest = await createOperatorIntentDigest('operator', 'activity', 'null');
    expect(await secured.prepareAuthorized({ operatorId: 'operator', activityId: 'activity', intentDigest,
      expectedRevision: 1, deadline: claims.expiresAt * 1000, startExpiresAt: Date.now() + 60_000,
      startVerifier: 'd'.repeat(64) }, context)).toEqual({ ok: true, phase: 'prepared' });
    expect(await secured.getExecutionContext()).toMatchObject({ activityId: 'activity', operatorId: 'operator',
      owner: { email: 'owner@example.test' }, artifactDigest: 'a'.repeat(64), policyDigest: 'b'.repeat(64) });
    expect(JSON.stringify(await secured.getExecutionContext())).not.toContain('private.jwt');
    const renewed = { ...claims, expiresAt: claims.expiresAt + 300 };
    const identity = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const request = new Request(input, init);
      expect(request.url).toBe(`${claims.issuer}/cdn-cgi/access/get-identity`);
      const cookie = request.headers.get('cookie');
      if (cookie !== 'CF_Authorization=renewed.jwt' && cookie !== 'CF_Authorization=attacker.jwt')
        return new Response(null, { status: 401 });
      return Response.json({ user_uuid: cookie === 'CF_Authorization=renewed.jwt' ? claims.subject : 'other',
        email: claims.email });
    });
    try {
      expect(await secured.reauthenticate(renewed, 'renewed.jwt')).toMatchObject({ expiresAt: renewed.expiresAt });
      await expect(secured.reauthenticate({ ...renewed, subject: 'other' }, 'attacker.jwt')).rejects.toThrow('owner');
    } finally { identity.mockRestore(); }
  }, false));

  it('REQ-OPERATOR-053: stopping the bound session durably fences a prepared Action activity before either start path', () => withActivity(async ({ ctx, activityEnv, token }) => {
    const human: VerifiedHumanAccessClaims = { subject: 'owner', email: 'owner@example.test',
      issuer: 'https://access.example.test', audiences: ['audience'], issuedAt: Math.floor(Date.now() / 1000) - 10,
      expiresAt: Math.floor(Date.now() / 1000) + 300 };
    const encryption = { ENCRYPTION_KEY: btoa('a'.repeat(32)) };
    const secured = new OperatorActivity(ctx, { ...activityEnv, ...encryption });
    const context = await createOperatorExecutionContext({ activityId: 'activity', operatorId: 'operator',
      artifactDigest: 'a'.repeat(64), policyDigest: 'b'.repeat(64), human, accessJwt: 'private.jwt' }, encryption);
    const binding = { repositoryId: 138, pullRequest: 34, contextDigest: 'c'.repeat(64),
      session: { bucket: 'owner-bucket', sessionId: 'session01', generation: 1 } };
    const verifier = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)))]
      .map(byte => byte.toString(16).padStart(2, '0')).join('');
    const deadline = human.expiresAt * 1000;
    const intentDigest = await createOperatorIntentDigest('operator', 'activity', 'null');
    expect(await secured.prepareAuthorized({ operatorId: 'operator', activityId: 'activity', intentDigest,
      expectedRevision: 1, deadline, startExpiresAt: deadline - 1_000, startVerifier: verifier }, context,
    'null', binding)).toMatchObject({ ok: true, phase: 'prepared' });
    expect(await secured.cancelBoundaryStart(binding)).toMatchObject({ ok: true });
    expect(await secured.getAdmission()).toMatchObject({ phase: 'cancelled' });
    expect(await secured.start(token)).toMatchObject({ ok: false });
    expect(await secured.startWebhook(token)).toMatchObject({ ok: false });
    expect(await secured.getRuntimePlan()).toBeNull();
  }, false));

  it('REQ-OPERATOR-003 AC4: shorter reauthentication fences prepared uploads but preserves sealed replies', () => withActivity(async ({ registry, ctx, activityEnv, token }) => {
    const now = Date.now();
    const policyJson = JSON.stringify({ schemaVersion: 1, networkHosts: [], github: { repositories: [], methods: [] },
      storage: { readPrefixes: [], writePrefixes: [] }, inference: { routeIds: [], defaultRouteId: null,
        reasoningLevels: [], defaultReasoningLevel: null, inheritUserDefaults: false } });
    await registry.create('operator');
    await registry.setPolicy('operator', policyJson, 1);
    await registry.approve('operator', 'a'.repeat(64), 2);
    await registry.setEnabled('operator', true, 3);
    const hash = async (text: string) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',
      new TextEncoder().encode(text)))).map(byte => byte.toString(16).padStart(2, '0')).join('');
    const policyDigest = await hash(policyJson);
    const domain = 'activity-short-reauth.cloudflareaccess.com', issuer = `https://${domain}`;
    const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
    if (!('privateKey' in pair) || !('publicKey' in pair)) throw new Error('Expected RSA key pair');
    const jwk = { ...await crypto.subtle.exportKey('jwk', pair.publicKey), kid: 'short-reauth', alg: 'RS256', use: 'sig' };
    const encode = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const json = (value: unknown) => encode(new TextEncoder().encode(JSON.stringify(value)));
    const credentials = new Set<string>();
    // Only external Access transports are fixtures; claims come from the real verifier.
    const identity = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const request = new Request(input, init);
      if (request.url === `${issuer}/cdn-cgi/access/certs`) return Response.json({ keys: [jwk] });
      if (request.url === `${issuer}/cdn-cgi/access/get-identity` && request.redirect === 'manual'
        && credentials.has(request.headers.get('cookie') ?? '')) {
        return Response.json({ user_uuid: 'owner', email: 'owner@example.test' });
      }
      return new Response(null, { status: 401 });
    });
    const credential = async (expiresAt: number) => {
      const signed = `${json({ alg: 'RS256', kid: jwk.kid })}.${json({ type: 'app', sub: 'owner',
        email: 'owner@example.test', iss: issuer, aud: ['audience'], iat: Math.floor(now / 1000) - 10, exp: expiresAt })}`;
      const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', pair.privateKey, new TextEncoder().encode(signed));
      const accessJwt = `${signed}.${encode(new Uint8Array(signature))}`;
      const human = await verifyHumanAccessJWT(accessJwt, domain, 'audience');
      if (!human) throw new Error('Expected verified fixture Access credential');
      credentials.add(`CF_Authorization=${accessJwt}`);
      return { human, accessJwt };
    };
    const clock = vi.spyOn(Date, 'now');
    try {
      const { human, accessJwt } = await credential(Math.floor(now / 1000) + 300);
      const encryption = { ENCRYPTION_KEY: btoa('a'.repeat(32)) };
      const context = await createOperatorExecutionContext({ activityId: 'activity', operatorId: 'operator',
        artifactDigest: 'a'.repeat(64), policyDigest, human, accessJwt }, encryption);
      const activity = new OperatorActivity(ctx, { ...activityEnv, ...encryption });
      const intentDigest = await createOperatorIntentDigest('operator', 'activity', 'null');
      expect(await activity.prepareAuthorized({ operatorId: 'operator', activityId: 'activity', intentDigest,
        expectedRevision: 4, deadline: human.expiresAt * 1000, startExpiresAt: now + 60_000,
        startVerifier: await hash(token) }, context)).toMatchObject({ ok: true });
      expect(await activity.start(token)).toEqual({ ok: true, phase: 'queued' });
      for (const operationId of ['pending', 'sealed']) {
        expect(await activity.prepareSync({ operationId, sessionId: 'session-1', requestDigest: 'd'.repeat(64),
          policyDigest, prefix: `.codeflare/operators/activity/${operationId}/`, keys: ['Operators/result.txt'],
          deadline: now + 60_000 })).toEqual({ ok: true, phase: 'prepared' });
      }
      expect(await activity.authorizeSyncWrite('pending', 'Operators/result.txt')).toEqual({ ok: true });
      expect(await activity.recordSyncUploaded('sealed', 'e'.repeat(64))).toEqual({ ok: true, phase: 'uploaded' });
      const { human: shorter, accessJwt: shorterJwt } = await credential(Math.floor(now / 1000) + 15);
      expect(await activity.reauthenticate(shorter, shorterJwt)).toMatchObject({ expiresAt: shorter.expiresAt });
      clock.mockReturnValue(shorter.expiresAt * 1000);
      expect(await activity.authorizeSyncWrite('pending', 'Operators/result.txt')).toEqual({ ok: false, reason: 'authority-expired' });
      expect(await activity.recordSyncUploaded('pending', 'e'.repeat(64))).toEqual({ ok: false, reason: 'authority-expired' });
      expect(await activity.getSync('pending')).toMatchObject({ phase: 'prepared' });
      expect(await activity.recordSyncUploaded('sealed', 'e'.repeat(64))).toEqual({ ok: true, phase: 'uploaded' });
    } finally { clock.mockRestore(); identity.mockRestore(); resetJWKSCache(); }
  }, false));

  it('queues authorized intent only when registry artifact and policy identities match', () => withActivity(async ({ registry, ctx, activityEnv, token }) => {
    const policyJson = JSON.stringify({ schemaVersion: 1, networkHosts: [], github: { repositories: [], methods: [] },
      storage: { readPrefixes: [], writePrefixes: [] }, inference: { routeIds: [], defaultRouteId: null,
        reasoningLevels: [], defaultReasoningLevel: null, inheritUserDefaults: false } });
    expect((await registry.create('operator')).ok).toBe(true);
    expect((await registry.setPolicy('operator', policyJson, 1)).ok).toBe(true);
    expect((await registry.approve('operator', 'a'.repeat(64), 2)).ok).toBe(true);
    expect((await registry.setEnabled('operator', true, 3)).ok).toBe(true);
    const policyDigest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(policyJson))))
      .map(byte => byte.toString(16).padStart(2, '0')).join('');
    const claims: VerifiedHumanAccessClaims = { subject: 'owner', email: 'owner@example.test',
      issuer: 'https://access.example.test', audiences: ['audience'], issuedAt: Math.floor(Date.now() / 1000) - 10,
      expiresAt: Math.floor(Date.now() / 1000) + 300 };
    const encryption = { ENCRYPTION_KEY: btoa('a'.repeat(32)) };
    const context = await createOperatorExecutionContext({ activityId: 'activity', operatorId: 'operator',
      artifactDigest: 'a'.repeat(64), policyDigest, human: claims, accessJwt: 'private.jwt' }, encryption);
    const secured = new OperatorActivity(ctx, { ...activityEnv, ...encryption });
    const verifier = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))))
      .map(byte => byte.toString(16).padStart(2, '0')).join('');
    const intentDigest = await createOperatorIntentDigest('operator', 'activity', 'null');
    expect(await secured.prepareAuthorized({ operatorId: 'operator', activityId: 'activity', intentDigest,
      expectedRevision: 4, deadline: claims.expiresAt * 1000, startExpiresAt: Date.now() + 60_000,
      startVerifier: verifier }, context)).toEqual({ ok: true, phase: 'prepared' });
    const ownerKey = await operatorOwnerKey(context.owner);
    expect(await registry.listOwnedActivities(ownerKey)).toEqual([]);
    expect(await secured.ownsPrepared(ownerKey)).toBe(true);
    expect(await secured.ownsPrepared('f'.repeat(64))).toBe(false);
    expect(await secured.start(token)).toEqual({ ok: true, phase: 'queued' });
    expect(await secured.ownsPrepared(ownerKey)).toBe(false);
    expect(await registry.listOwnedActivities(ownerKey)).toHaveLength(1);
    expect(await secured.getExecutionContext()).toMatchObject({ artifactDigest: 'a'.repeat(64), policyDigest });
    expect(await secured.getRuntimePlan()).toMatchObject({ activityId: 'activity', invocationJson: 'null',
      receipt: { operatorId: 'operator' }, executionContext: { protectedAccessCiphertext: expect.stringMatching(/^v1:/) } });
    expect(JSON.stringify(await secured.getAdmission())).not.toContain('protectedAccessCiphertext');
    expect(JSON.stringify(await secured.getBrowserDetail())).not.toContain('protectedAccessCiphertext');

    const sync = { operationId: 'sync-1', sessionId: 'session-1', requestDigest: 'd'.repeat(64), policyDigest,
      prefix: '.codeflare/operators/activity/sync-1/', keys: ['Operators/Gate 1/result.txt'],
      deadline: Date.now() + 60_000 };
    expect(await secured.prepareSync(sync)).toEqual({ ok: true, phase: 'prepared' });
    expect(await secured.prepareSync(sync)).toEqual({ ok: true, phase: 'prepared' });
    expect(await secured.authorizeSyncWrite('sync-1', `${sync.prefix}manifest.json`)).toEqual({ ok: true });
    expect(await secured.authorizeSyncWrite('sync-1', sync.keys[0])).toEqual({ ok: true });
    expect(await secured.authorizeSyncWrite('sync-1', 'Operators/Gate 1/undeclared.txt'))
      .toEqual({ ok: false, reason: 'invalid-scope' });
    expect(await secured.recordSyncUploaded('sync-1', 'e'.repeat(64))).toEqual({ ok: true, phase: 'uploaded' });
    expect(await secured.authorizeSyncWrite('sync-1', `${sync.prefix}late.txt`)).toEqual({ ok: false, reason: 'sealed' });
    expect(await secured.recordSyncVerified('sync-1', { manifestDigest: 'f'.repeat(64), filesVerified: 1, bytesVerified: 6 }))
      .toEqual({ ok: false, reason: 'evidence-mismatch' });
    expect(await secured.recordSyncVerified('sync-1', { manifestDigest: 'e'.repeat(64), filesVerified: 1, bytesVerified: 6 }))
      .toEqual({ ok: true, phase: 'verified' });
    expect(await secured.getSync('sync-1')).toMatchObject({ phase: 'verified', manifestDigest: 'e'.repeat(64),
      evidence: { filesVerified: 1, bytesVerified: 6 } });
    expect(await secured.authorizeSyncRead(`${sync.prefix}manifest.json`, 64 * 1024)).toEqual({ ok: true });
    expect(await secured.authorizeSyncRead(sync.keys[0], 64 * 1024)).toEqual({ ok: true });
    expect(await secured.authorizeSyncRead('Operators/foreign.txt', 64 * 1024)).toEqual({ ok: false });
    expect(JSON.stringify(await secured.getSync('sync-1'))).not.toContain('private.jwt');

    expect(await secured.beginDrive()).toMatchObject({ ok: true, state: { generation: 1 } });
    expect(await secured.operatorGenerationCurrent(1)).toBe(true);
    expect(await secured.operatorGenerationCurrent(2)).toBe(false);
    const review = { generation: 1, repositoryId: 12, pullRequest: 34, head: '1'.repeat(40),
      releaseDigest: 'a'.repeat(64), packageDigest: '6'.repeat(64), resourceDigest: '7'.repeat(64),
      packetDigest: '2'.repeat(64), requiredLanes: ['security', 'contract'] };
    expect(await secured.prepareReviewState(review)).toMatchObject({ ok: true, state: { requiredLanes: ['security', 'contract'] } });
    expect(await secured.recordReviewLane(2, review.head, 'security', '3'.repeat(64)))
      .toEqual({ ok: false, reason: 'stale-generation' });
    expect(await secured.recordReviewLane(1, review.head, 'undeclared', '3'.repeat(64)))
      .toEqual({ ok: false, reason: 'invalid' });
    expect(await secured.recordReviewLane(1, review.head, 'security', '3'.repeat(64))).toMatchObject({ ok: true });
    expect(await secured.sealReview(1, review.head, 'sync-1')).toEqual({ ok: false, reason: 'incomplete' });
    expect(await secured.recordReviewLane(1, review.head, 'contract', '4'.repeat(64))).toMatchObject({ ok: true });
    expect(await secured.sealReview(1, review.head, 'sync-1')).toMatchObject({ ok: true, state: { sealedSyncOperationId: 'sync-1' } });

    expect(await secured.reserveReviewPublication(1, review.head, 'publish-1', '5'.repeat(64)))
      .toMatchObject({ ok: true, state: { publication: { phase: 'reserved' } } });
    expect(await secured.reserveReviewPublication(1, review.head, 'publish-1', '6'.repeat(64)))
      .toEqual({ ok: false, reason: 'conflict' });
    expect(await secured.markReviewPublicationUnknown(1, review.head, 'publish-1', '5'.repeat(64)))
      .toMatchObject({ ok: true, state: { publication: { phase: 'unknown' } } });
    expect(await secured.reserveReviewPublication(1, review.head, 'publish-1', '5'.repeat(64)))
      .toEqual({ ok: false, reason: 'unknown' });
    expect(await secured.completeReviewPublication(1, review.head, 'publish-1', '5'.repeat(64), { checkId: 1, recordId: 2 }))
      .toEqual({ ok: false, reason: 'unknown' });
    expect(await secured.reconcileReviewPublication(1, review.head, 'publish-1', '5'.repeat(64), { checkId: 1, recordId: 2 }))
      .toMatchObject({ ok: true, state: { publication: { phase: 'completed', receipt: { checkId: 1, recordId: 2 } } } });
    expect(await secured.reconcileReviewPublication(1, review.head, 'publish-1', '8'.repeat(64), { checkId: 1, recordId: 2 }))
      .toEqual({ ok: false, reason: 'conflict' });
    const reconstructed = new OperatorActivity(ctx, { ...activityEnv, ...encryption });
    expect(await reconstructed.getReviewState()).toMatchObject({ ...review,
      sealedSyncOperationId: 'sync-1', publication: { phase: 'completed', receipt: { checkId: 1, recordId: 2 } } });

    const expiringSync = { ...sync, operationId: 'sync-expiry',
      prefix: '.codeflare/operators/activity/sync-expiry/', deadline: claims.expiresAt * 1000 };
    expect(await reconstructed.prepareSync(expiringSync)).toEqual({ ok: true, phase: 'prepared' });
    expect(await reconstructed.authorizeSyncWrite(expiringSync.operationId, expiringSync.keys[0])).toEqual({ ok: true });
    const clock = vi.spyOn(Date, 'now').mockReturnValue(claims.expiresAt * 1000 + 1);
    try {
      expect(await reconstructed.beginDrive()).toEqual({ ok: false, reason: 'authority-expired' });
      expect(await reconstructed.prepareSync(expiringSync)).toEqual({ ok: false, reason: 'authority-expired' });
      for (const key of [expiringSync.keys[0], `${expiringSync.prefix}manifest.json`]) {
        expect(await reconstructed.authorizeSyncWrite(expiringSync.operationId, key))
          .toEqual({ ok: false, reason: 'authority-expired' });
      }
      expect(await reconstructed.recordSyncUploaded(expiringSync.operationId, 'e'.repeat(64)))
        .toEqual({ ok: false, reason: 'authority-expired' });
      expect(await reconstructed.getSync(expiringSync.operationId))
        .toMatchObject({ phase: 'prepared', manifestDigest: null, evidence: null });
    } finally { clock.mockRestore(); }
  }, false));

  it('rejects context/intent substitution and authority extending beyond the signed expiry', () => withActivity(async ({ ctx, activityEnv }) => {
    const claims: VerifiedHumanAccessClaims = { subject: 'owner', email: 'owner@example.test',
      issuer: 'https://access.example.test', audiences: ['audience'], issuedAt: Math.floor(Date.now() / 1000) - 10,
      expiresAt: Math.floor(Date.now() / 1000) + 300 };
    const encryption = { ENCRYPTION_KEY: btoa('a'.repeat(32)) };
    const context = await createOperatorExecutionContext({ activityId: 'activity', operatorId: 'operator',
      artifactDigest: 'a'.repeat(64), policyDigest: 'b'.repeat(64), human: claims, accessJwt: 'private.jwt' }, encryption);
    const secured = new OperatorActivity(ctx, { ...activityEnv, ...encryption });
    const base = { operatorId: 'operator', activityId: 'activity',
      intentDigest: await createOperatorIntentDigest('operator', 'activity', 'null'), expectedRevision: 1,
      deadline: claims.expiresAt * 1000, startExpiresAt: Date.now() + 60_000, startVerifier: 'd'.repeat(64) };
    expect(await secured.prepareAuthorized({ ...base, intentDigest: 'c'.repeat(64) }, context))
      .toEqual({ ok: false, reason: 'admission-denied' });
    expect(await secured.prepareAuthorized({ ...base, operatorId: 'substitute' }, context)).toEqual({ ok: false, reason: 'admission-denied' });
    expect(await secured.prepareAuthorized({ ...base, deadline: claims.expiresAt * 1000 + 1 }, context)).toEqual({ ok: false, reason: 'authority-expired' });
    expect(await secured.getExecutionContext()).toBeNull();
  }, false));

  it('REQ-OPERATOR-006/031: concurrent start yields one durable winner and observation preserves result authority', () => withActivity(async ({ activity, registry, token, ctx, activityEnv }) => {
    const reconstructed = new OperatorActivity(ctx, activityEnv);
    const attempts = await Promise.all([activity.startWebhook(token), reconstructed.startWebhook(token)]);
    expect(attempts.map(attempt => attempt.ok).sort()).toEqual([false, true]);
    const winner = attempts.find(attempt => attempt.ok);
    if (!winner?.ok) throw new Error('Expected one successful webhook start');
    expect(winner.phase).toBe('queued');
    expect(winner.readCapability).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(winner.readCapability).not.toBe(token);
    expect(await reconstructed.getWebhookStatus(token)).toMatchObject({ ok: false });
    expect(await reconstructed.getWebhookStatus(winner.readCapability)).toMatchObject({ ok: true, terminal: false });
    expect(await reconstructed.redeemWebhookResult(winner.readCapability)).toEqual({ ok: false, reason: 'not-ready' });
    expect(await reconstructed.beginDrive()).toMatchObject({ ok: true, state: { generation: 1 } });
    expect(await reconstructed.commitDrive(1, { schemaVersion: 1, status: 'completed', checkpoint: null,
      result: { output: 'Original result' } })).toMatchObject({ ok: true });
    expect((await registry.setEnabled('operator', false, 3)).ok).toBe(true);
    expect(await activity.redeemWebhookResult(winner.readCapability))
      .toMatchObject({ ok: true, terminal: true, result: { output: 'Original result' } });
    expect(await new OperatorActivity(ctx, activityEnv).startWebhook(token)).toMatchObject({ ok: false });
  }, true, false));

  it.each(['failed', 'cancelled', 'expired', 'superseded'] as const)(
    'REQ-OPERATOR-006: returns bounded terminal evidence for %s without rerunning work', outcome => withActivity(async ({ activity, token, deadline }) => {
      const started = await activity.startWebhook(token);
      if (!started.ok) throw new Error('Expected webhook start');
      if (outcome === 'expired') {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(deadline + 1);
      } else {
        expect(await activity.beginDrive()).toMatchObject({ ok: true, state: { generation: 1 } });
        if (outcome === 'failed') {
          expect(await activity.commitDrive(1, { schemaVersion: 1, status: 'failed', checkpoint: null,
            result: { message: 'x'.repeat(64 * 1024) } })).toEqual({ ok: false, reason: 'invalid-update' });
          expect(await activity.commitDrive(1, { schemaVersion: 1, status: 'failed', checkpoint: null,
            result: { message: 'Bounded failure' } })).toMatchObject({ ok: true });
        } else if (outcome === 'cancelled') {
          expect(await activity.cancelDrive()).toMatchObject({ ok: true });
        } else {
          expect(await activity.interruptDrive(1)).toMatchObject({ ok: true });
        }
      }
      try {
        const result = await activity.redeemWebhookResult(started.readCapability);
        const status = outcome === 'cancelled' ? 'cancel-requested' : outcome === 'superseded' ? 'unknown' : outcome;
        expect(result).toMatchObject({ ok: true, terminal: true, status });
        expect(new TextEncoder().encode(JSON.stringify(result)).byteLength).toBeLessThan(64 * 1024);
        expect(await activity.startWebhook(token)).toMatchObject({ ok: false });
      } finally { if (outcome === 'expired') vi.useRealTimers(); }
    }, true, false),
  );

  it('rereads identical immutable terminal bytes after lost delivery only with the original read capability', () => withActivity(async ({ activity, token, ctx, activityEnv }) => {
    const started = await activity.startWebhook(token);
    expect(started).toMatchObject({ ok: true, phase: 'queued' });
    expect(started.ok && started.readCapability).toMatch(/^[A-Za-z0-9_-]{43}$/);
    if (!started.ok) throw new Error('expected webhook start');
    expect(await activity.getWebhookStatus(started.readCapability)).toMatchObject({ ok: true, terminal: false });
    expect(await activity.redeemWebhookResult(started.readCapability)).toEqual({ ok: false, reason: 'not-ready' });
    expect(await activity.beginDrive()).toMatchObject({ ok: true, state: { generation: 1 } });
    expect(await activity.commitDrive(1, { schemaVersion: 1, status: 'completed', checkpoint: null,
      result: { output: 'bounded' } })).toMatchObject({ ok: true });
    const first = await activity.redeemWebhookResult(started.readCapability);
    expect(first).toMatchObject({ ok: true, terminal: true, generation: 1, result: { output: 'bounded' } });
    const reconstructed = new OperatorActivity(ctx, activityEnv);
    const redemptions = await Promise.all([
      activity.redeemWebhookResult(started.readCapability),
      reconstructed.redeemWebhookResult(started.readCapability),
    ]);
    expect(redemptions).toEqual([first, first]);
    expect(await reconstructed.redeemWebhookResult('r'.repeat(43))).toEqual({ ok: false, reason: 'invalid-capability' });
    expect(await activity.getWebhookStatus(started.readCapability)).toEqual({ ok: false, reason: 'consumed' });
    expect(await reconstructed.continueWebhook(started.readCapability, 1)).toEqual({ ok: false, reason: 'consumed' });
    expect(await reconstructed.startWebhook(token)).toMatchObject({ ok: false });
  }, true, false));

  it('REQ-OPERATOR-053: original read authority survives only until activity deadline plus two hours', () => withActivity(async ({ activity, token, deadline }) => {
    const started = await activity.startWebhook(token);
    if (!started.ok) throw Error('Expected start');
    expect(await activity.beginDrive()).toMatchObject({ ok: true, state: { generation: 1 } });
    expect(await activity.commitDrive(1, { schemaVersion: 1, status: 'completed', checkpoint: null,
      result: { output: 'bounded' } })).toMatchObject({ ok: true });
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(deadline + 2 * 60 * 60_000 - 1);
      expect(await activity.redeemWebhookResult(started.readCapability))
        .toMatchObject({ ok: true, terminal: true, result: { output: 'bounded' } });
      vi.setSystemTime(deadline + 2 * 60 * 60_000);
      expect(await activity.redeemWebhookResult(started.readCapability))
        .toEqual({ ok: false, reason: 'capability-expired' });
    } finally { vi.useRealTimers(); }
  }, true, false));

  it('caps an already-issued read capability at the deadline plus two hours', () => withActivity(async ({ activity, token, ctx, deadline }) => {
    const started = await activity.startWebhook(token);
    if (!started.ok) throw Error('Expected start');
    expect(await activity.beginDrive()).toMatchObject({ ok: true, state: { generation: 1 } });
    expect(await activity.commitDrive(1, { schemaVersion: 1, status: 'completed', checkpoint: null,
      result: { output: 'bounded' } })).toMatchObject({ ok: true });
    // A previously issued capability may carry the older seven-day persisted expiry.
    const existing = await ctx.storage.get<{ webhook: { expiresAt: number } }>('admission');
    await ctx.storage.put('admission', { ...existing, webhook: { ...existing!.webhook,
      expiresAt: deadline + 7 * 24 * 60 * 60_000 } });
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(deadline + 2 * 60 * 60_000);
      expect(await activity.redeemWebhookResult(started.readCapability))
        .toEqual({ ok: false, reason: 'capability-expired' });
      expect(await activity.getWebhookStatus(started.readCapability))
        .toEqual({ ok: false, reason: 'capability-expired' });
    } finally { vi.useRealTimers(); }
  }, true, false));

  it('rejects terminal reread when its original read authority has expired', () => withActivity(async ({ activity, token, ctx, activityEnv }) => {
    const started = await activity.startWebhook(token);
    if (!started.ok) throw Error('Expected start');
    expect(await activity.beginDrive()).toMatchObject({ ok: true, state: { generation: 1 } });
    expect(await activity.commitDrive(1, { schemaVersion: 1, status: 'completed', checkpoint: null,
      result: { output: 'bounded' } })).toMatchObject({ ok: true });
    expect(await activity.redeemWebhookResult(started.readCapability)).toMatchObject({ ok: true, terminal: true });
    const state = await ctx.storage.get<{ webhook: { expiresAt: number } }>('admission');
    if (!state) throw Error('Expected admitted read authority');
    await ctx.storage.put('admission', { ...state, webhook: { ...state.webhook, expiresAt: Date.now() - 1 } });
    expect(await new OperatorActivity(ctx, activityEnv).redeemWebhookResult(started.readCapability))
      .toEqual({ ok: false, reason: 'capability-expired' });
  }, true, false));

  it('REQ-OPERATOR-053: webhook continuation is single-use for each durable waiting generation', () => withActivity(async ({ activity, token, ctx, activityEnv }) => {
    const started = await activity.startWebhook(token);
    expect(started.ok).toBe(true);
    if (!started.ok) throw new Error('expected webhook start');
    expect(await activity.beginDrive()).toMatchObject({ ok: true, state: { generation: 1 } });
    expect(await activity.continueWebhook(started.readCapability, 1)).toEqual({ ok: false, reason: 'not-ready' });
    expect(await activity.commitDrive(1, { schemaVersion: 1, status: 'waiting', checkpoint: { step: 1 } }))
      .toMatchObject({ ok: true });
    expect(await activity.getWebhookStatus(started.readCapability))
      .toMatchObject({ ok: true, terminal: false, status: 'waiting', generation: 1 });
    const contenders = await Promise.all([
      activity.continueWebhook(started.readCapability, 1), activity.continueWebhook(started.readCapability, 1),
    ]);
    expect(contenders.filter(outcome => outcome.ok)).toEqual([{ ok: true, phase: 'queued' }]);
    expect(contenders.filter(outcome => !outcome.ok)).toEqual([{ ok: false, reason: 'already-started' }]);
    const reconstructed = new OperatorActivity(ctx, activityEnv);
    expect(await reconstructed.continueWebhook(started.readCapability, 1))
      .toEqual({ ok: false, reason: 'already-started' });
    expect(await activity.getWebhookStatus(started.readCapability))
      .toMatchObject({ ok: true, status: 'waiting', generation: 1 });
    expect(await activity.beginDrive()).toMatchObject({ ok: true, state: { generation: 2 } });
    expect(await activity.commitDrive(2, { schemaVersion: 1, status: 'waiting', checkpoint: { step: 2 } }))
      .toMatchObject({ ok: true });
    expect(await activity.getWebhookStatus(started.readCapability))
      .toMatchObject({ ok: true, status: 'waiting', generation: 2 });
    expect(await activity.continueWebhook(started.readCapability, 1))
      .toEqual({ ok: false, reason: 'stale-generation' });
    expect(await activity.beginDrive(1)).toEqual({ ok: false, reason: 'stale-drive' });
    expect(await activity.fenceRuntimeFailure(1)).toEqual({ ok: false, reason: 'stale-drive' });
    expect(await activity.getWebhookStatus(started.readCapability))
      .toMatchObject({ ok: true, status: 'waiting', generation: 2 });
    expect(await activity.continueWebhook(started.readCapability, 2)).toEqual({ ok: true, phase: 'queued' });
    expect(await activity.beginDrive(2)).toMatchObject({ ok: true, state: { generation: 3 } });
  }, true, false));

  it('denies drive operations when admission does not exist', () => withActivity(async ({ activity }) => {
    expect(await activity.getAdmission()).toBeNull();
    expect(await activity.beginDrive()).toEqual({ ok: false, reason: 'not-admitted' });
    expect(await activity.commitDrive(1, update)).toEqual({ ok: false, reason: 'not-admitted' });
    expect(await activity.cancelDrive()).toEqual({ ok: false, reason: 'not-admitted' });
    expect(await activity.start('invalid')).toEqual({ ok: false, reason: 'invalid-capability' });
    expect(await activity.start('s'.repeat(43))).toEqual({ ok: false, reason: 'not-prepared' });
  }, false));
});
