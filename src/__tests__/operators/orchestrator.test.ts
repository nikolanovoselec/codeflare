import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../../types';
import { prepareOperatorActivity, runOperatorActivity } from '../../operators/orchestrator';
import { createOperatorIntentDigest, type BoundaryActivityBinding, type OperatorActivityPreparation } from '../../operators/activity';
import { createOperatorExecutionContext, type OperatorExecutionContext } from '../../operators/execution-context';
import { sealOperatorSecret } from '../../operators/protected-secrets';

const claims = {
  subject: 'owner', email: 'owner@example.test', issuer: 'https://access.example.test', audiences: ['audience'],
  issuedAt: Math.floor(Date.now() / 1000) - 10, expiresAt: Math.floor(Date.now() / 1000) + 300,
};
const encryption = { ENCRYPTION_KEY: btoa('a'.repeat(32)) };

async function sha256(bytes: Uint8Array | string): Promise<string> {
  const value = typeof bytes === 'string' ? new TextEncoder().encode(bytes) : bytes;
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', value)))
    .map(byte => byte.toString(16).padStart(2, '0')).join('');
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('REQ-OPERATOR-018: request-attached production orchestration', () => {
  it('uses only a parent-reserved activity identity when preparing a boundary handoff', async () => {
    const reserved = 'reservation-activity';
    let persisted: { activityId: string; operatorId: string } | null = null;
    const env = { ...encryption,
      OPERATOR_REGISTRY: { getByName: () => ({ resolveForExecution: async () => ({ ok: true, value: {
        operatorId: 'reviewer', revision: 7, artifactDigest: 'a'.repeat(64), manifestJson: '{}', policyJson: '{}',
      } }) }) },
      OPERATOR_ACTIVITY: { getByName: () => ({ prepareAuthorized: async (intent: typeof persisted) => {
        persisted = intent; return { ok: true, phase: 'prepared' };
      } }) },
    } as unknown as Env;
    const result = await prepareOperatorActivity({ operatorId: 'reviewer',
      invocation: { activityId: 'caller-selected' } }, { human: claims, accessJwt: 'private.jwt' }, env,
    { activityId: reserved });
    expect(result.activityId).toBe(reserved);
    expect(persisted).toMatchObject({ activityId: reserved, operatorId: 'reviewer' });
    expect(result.activityId).not.toBe('caller-selected');
  });
  it('server-generates activity authority and persists bounded invocation before returning a start capability', async () => {
    const prepareAuthorized = vi.fn(async () => ({ ok: true, phase: 'prepared' }));
    const registry = { resolveForExecution: vi.fn(async () => ({ ok: true, value: {
      operatorId: 'reviewer', revision: 7, artifactDigest: 'a'.repeat(64), manifestJson: '{}', policyJson: '{"schemaVersion":1}',
    } })) };
    const env = { ...encryption,
      OPERATOR_REGISTRY: { getByName: () => registry },
      OPERATOR_ACTIVITY: { getByName: () => ({ prepareAuthorized }) },
    } as unknown as Env;
    const result = await prepareOperatorActivity({ operatorId: 'reviewer', invocation: { repository: 'owner/repo' } },
      { human: claims, accessJwt: 'private.jwt' }, env);

    expect(result.activityId).toMatch(/^[0-9a-f-]{36}$/);
    expect(result.startCapability).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(result.startExpiresAt).toBeLessThanOrEqual(Date.now() + 5 * 60_000);
    expect(registry.resolveForExecution).toHaveBeenCalledWith('reviewer');
    expect(prepareAuthorized).toHaveBeenCalledWith(expect.objectContaining({ activityId: result.activityId,
      operatorId: 'reviewer', expectedRevision: 7, startVerifier: expect.stringMatching(/^[0-9a-f]{64}$/) }),
    expect.objectContaining({ activityId: result.activityId, operatorId: 'reviewer',
      protectedAccessCiphertext: expect.stringMatching(/^v1:/) }), '{"repository":"owner/repo"}');
    expect(JSON.stringify(prepareAuthorized.mock.calls[0])).not.toContain('private.jwt');
  });

  it('rejects the retired Gate 1 fixture before Registry or Activity I/O', async () => {
    const resolveForExecution = vi.fn();
    const prepareAuthorized = vi.fn();
    const env = { ...encryption,
      OPERATOR_REGISTRY: { getByName: () => ({ resolveForExecution }) },
      OPERATOR_ACTIVITY: { getByName: () => ({ prepareAuthorized }) },
    } as unknown as Env;
    await expect(prepareOperatorActivity({ operatorId: 'codeflare-gate1-fixture', invocation: {} },
      { human: claims, accessJwt: 'private.jwt' }, env)).rejects.toMatchObject({ statusCode: 404 });
    expect(resolveForExecution).not.toHaveBeenCalled();
    expect(prepareAuthorized).not.toHaveBeenCalled();
  });

  it('uses the admission-pinned distribution and direct-only deny-default bindings for one bounded drive', async () => {
    const bundle = { schemaVersion: 1, interfaceVersion: 1, compatibilityDate: '2026-02-05',
      compatibilityFlags: ['nodejs_compat'], mainModule: 'index.js', modules: { 'index.js': { js: 'export default {}' } } };
    const bytes = new TextEncoder().encode(JSON.stringify(bundle));
    const artifactDigest = await sha256(bytes);
    const endpoint = 'https://publisher.example.test/operator.json';
    const manifestJson = JSON.stringify({ schemaVersion: 1, interfaceVersion: 1, id: 'reviewer', name: 'Reviewer',
      description: '', coreVersion: '1', intentVersion: '1', inputSchema: {}, requiredCapabilities: [],
      artifact: { path: '/bundle.json', sha256: artifactDigest, url: 'https://publisher.example.test/bundle.json' } });
    const context = await createOperatorExecutionContext({ activityId: 'activity-1', operatorId: 'reviewer',
      artifactDigest, policyDigest: 'b'.repeat(64), human: claims, accessJwt: 'private.jwt' }, encryption);
    const ciphertext = await sealOperatorSecret('connection-secret', encryption,
      { purpose: 'connection', recordId: 'reviewer' });
    const activity = {
      getRuntimePlan: vi.fn(async () => ({ activityId: 'activity-1', deadline: Date.now() + 60_000,
        invocationJson: '{"repository":"owner/repo"}', executionContext: context,
        receipt: { activityId: 'activity-1', operatorId: 'reviewer', intentDigest: 'c'.repeat(64), expectedRevision: 7,
          deadline: Date.now() + 60_000, artifactDigest, admittedAt: Date.now(), manifestJson, policyJson: '{}' } })),
      beginDrive: vi.fn(async () => ({ ok: true, state: { generation: 1, status: 'running', checkpoint: null, result: null } })),
      commitDrive: vi.fn(async (_generation: number, update: unknown) => ({ ok: true, state: update })),
      interruptDrive: vi.fn(async () => ({ ok: true, state: { generation: 2, status: 'unknown', checkpoint: null, result: null } })),
      fenceRuntimeFailure: vi.fn(async () => ({ ok: true, state: { generation: 1, status: 'unknown', checkpoint: null, result: null } })),
    };
    interface LoadedOptions { env: { OPERATOR: Fetcher }; globalOutbound: Fetcher | null }
    let loaded: LoadedOptions | undefined;
    let requestBody: unknown;
    const loader = { load: vi.fn((options: LoadedOptions) => {
      loaded = options;
      return { getEntrypoint: () => ({ fetch: async (request: Request) => {
        requestBody = await request.json();
        return Response.json({ schemaVersion: 1, status: 'completed', checkpoint: null, result: { ok: true } });
      } }) };
    }) };
    const registry = { getPinnedDistribution: vi.fn(async () => ({ endpoint, connectionSecretCiphertext: ciphertext })) };
    vi.stubGlobal('fetch', vi.fn(async () => new Response(bytes, { status: 200,
      headers: { 'content-type': 'application/json', 'content-length': String(bytes.byteLength) } })));
    const env = { ...encryption, LOADER: loader,
      OPERATOR_ACTIVITY: { getByName: () => activity }, OPERATOR_REGISTRY: { getByName: () => registry },
    } as unknown as Env;

    const loopback = { fetch: vi.fn(async () => new Response('loopback')) } as unknown as Fetcher;
    let capturedDeadline = 0;
    const bindLoopback = vi.fn((_activityId: string, _generation: number, driveDeadline: number) => {
      capturedDeadline = driveDeadline;
      return loopback;
    });
    const startedAt = Date.now();
    await runOperatorActivity('activity-1', env, bindLoopback);

    expect(registry.getPinnedDistribution).toHaveBeenCalledWith('activity-1');
    expect(fetch).toHaveBeenCalledOnce();
    expect((fetch as ReturnType<typeof vi.fn>).mock.calls[0]?.[0]).toMatchObject({ redirect: 'manual' });
    expect(loaded?.globalOutbound).toBeNull();
    expect(capturedDeadline).toBeGreaterThan(startedAt);
    expect(capturedDeadline).toBeLessThanOrEqual(startedAt + 30_000);
    expect(loaded?.env.OPERATOR).toBe(loopback);
    expect(requestBody).toMatchObject({ activityId: 'activity-1', generation: 1,
      invocation: { repository: 'owner/repo' } });
    expect(activity.commitDrive).toHaveBeenCalledOnce();
    expect(activity.interruptDrive).not.toHaveBeenCalled();
    expect(activity.fenceRuntimeFailure).not.toHaveBeenCalled();
  });

  it.each(['child-stall', 'artifact-delay', 'short-human'] as const)(
    'aborts and fences a stalled drive within the original shared deadline after %s', async boundary => {
    vi.useFakeTimers();
    const requestedAt = Date.now();
    const expiresAt = Math.floor((requestedAt + (boundary === 'short-human' ? 10_000 : 300_000)) / 1000);
    const deadline = Math.min(requestedAt + 60_000, expiresAt * 1000);
    const expectedDeadline = Math.min(requestedAt + 25_000, deadline);
    const outcome = { status: 'running', result: null as unknown };
    const bundle = { schemaVersion: 1, interfaceVersion: 1, compatibilityDate: '2026-02-05',
      compatibilityFlags: ['nodejs_compat'], mainModule: 'index.js', modules: { 'index.js': { js: 'export default {}' } } };
    const bytes = new TextEncoder().encode(JSON.stringify(bundle));
    const artifactDigest = await sha256(bytes);
    const endpoint = 'https://publisher.example.test/operator.json';
    const manifestJson = JSON.stringify({ schemaVersion: 1, interfaceVersion: 1, id: 'reviewer', name: 'Reviewer',
      description: '', coreVersion: '1', intentVersion: '1', inputSchema: {}, requiredCapabilities: [],
      artifact: { path: '/bundle.json', sha256: artifactDigest, url: 'https://publisher.example.test/bundle.json' } });
    const context = await createOperatorExecutionContext({ activityId: 'activity-1', operatorId: 'reviewer',
      artifactDigest, policyDigest: 'b'.repeat(64), human: { ...claims, expiresAt }, accessJwt: 'private.jwt' }, encryption);
    const ciphertext = await sealOperatorSecret('connection-secret', encryption,
      { purpose: 'connection', recordId: 'reviewer' });
    const commitDrive = vi.fn(async (_generation: number, update: { status: string; result: unknown }) => {
      outcome.status = update.status; outcome.result = update.result;
      return { ok: true, state: update };
    });
    const interruptDrive = vi.fn(async () => {
      outcome.status = 'unknown';
      return { ok: true, state: { generation: 2, status: 'unknown', checkpoint: null, result: null } };
    });
    const fenceRuntimeFailure = vi.fn();
    let aborted = false;
    const activity = {
      getRuntimePlan: vi.fn(async () => ({ activityId: 'activity-1', deadline,
        invocationJson: 'null', executionContext: context,
        receipt: { activityId: 'activity-1', operatorId: 'reviewer', intentDigest: 'c'.repeat(64), expectedRevision: 7,
          deadline, artifactDigest, admittedAt: requestedAt, manifestJson, policyJson: '{}' } })),
      beginDrive: vi.fn(async () => ({ ok: true,
        state: { generation: 1, status: 'running', checkpoint: null, result: null } })),
      commitDrive,
      interruptDrive,
      fenceRuntimeFailure,
    };
    const loader = { load: vi.fn(() => ({ getEntrypoint: () => ({ fetch: async (request: Request) =>
      new Promise<Response>((_resolve, reject) => request.signal.addEventListener('abort', () => {
        aborted = true;
        reject(new Error('aborted'));
      }, { once: true })) }) })) };
    const registry = { getPinnedDistribution: vi.fn(async () => ({ endpoint, connectionSecretCiphertext: ciphertext })) };
    vi.stubGlobal('fetch', vi.fn(async () => {
      if (boundary === 'artifact-delay') await new Promise(resolve => setTimeout(resolve, 10_000));
      return new Response(bytes, { status: 200,
        headers: { 'content-type': 'application/json', 'content-length': String(bytes.byteLength) } });
    }));
    const env = { ...encryption, LOADER: loader,
      OPERATOR_ACTIVITY: { getByName: () => activity }, OPERATOR_REGISTRY: { getByName: () => registry },
    } as unknown as Env;

    let boundDeadline: number | null = null;
    const attempt = runOperatorActivity('activity-1', env,
      (_id, _generation, driveDeadline) => {
        boundDeadline = driveDeadline;
        return { fetch: vi.fn() } as unknown as Fetcher;
      });
    await vi.advanceTimersByTimeAsync(expectedDeadline - requestedAt + 1);
    await attempt;

    expect(boundDeadline).toBe(expectedDeadline);
    expect(aborted).toBe(true);
    expect(outcome).toEqual({ status: 'unknown', result: null });
    expect(interruptDrive).toHaveBeenCalledOnce();
    expect(commitDrive).not.toHaveBeenCalled();
    expect(fenceRuntimeFailure).not.toHaveBeenCalled();
  });

  it('fences a failed attached runtime attempt without scheduling a replay', async () => {
    const fenceRuntimeFailure = vi.fn(async () => ({ ok: true, state: { status: 'unknown' } }));
    const activity = { getRuntimePlan: vi.fn(async () => ({ activityId: 'activity-1', deadline: Date.now() + 60_000,
      invocationJson: 'null', receipt: {}, executionContext: {} })), fenceRuntimeFailure };
    const env = { OPERATOR_ACTIVITY: { getByName: () => activity },
      OPERATOR_REGISTRY: { getByName: vi.fn() } } as unknown as Env;
    await runOperatorActivity('activity-1', env,
      () => ({ fetch: vi.fn() }) as unknown as Fetcher);
    expect(fenceRuntimeFailure).toHaveBeenCalledOnce();
    expect(activity.getRuntimePlan).toHaveBeenCalledOnce();
    expect(env.OPERATOR_REGISTRY!.getByName).not.toHaveBeenCalled();
  });
});


describe('REQ-OPERATOR-016/061: opaque application preparation', () => {
  function configured(configuration: unknown = { renovate: { repository: 'acme/updates', automaticRuns: false,
    repetitionIntervalSeconds: 900 } }, intentVersion = '3') {
    const prepared: Array<{ intent: { activityId: string; intentDigest: string }; invocation: string }> = [];
    const selection = { controlsRevision: 1, installation: { id: 'configured-install', revision: 2,
      enabled: true, releaseId: 'release', configurationJson: JSON.stringify(configuration),
      policy: { capabilities: ['fetch'], resourceProfileId: null } },
      operator: { operatorId: 'renovate-dispatcher', profile: 'dispatcher', revision: 1,
        policy: { capabilities: ['fetch'], resourceProfileId: null },
        invokers: { users: [claims.email], groups: [] } }, release: { id: 'release', bundleDigest: 'a'.repeat(64) },
      manifestJson: JSON.stringify({ schemaVersion: 1, interfaceVersion: 1, id: 'renovate-dispatcher',
        name: 'Opaque application', description: 'Application-owned input and configuration',
        coreVersion: '1', profile: 'dispatcher', intentVersion, inputSchema: {}, outputSchema: { type: 'object' },
        application: { controlVersion: 1 }, requiredCapabilities: ['fetch'],
        artifact: { path: '/operator-bundle.json', sha256: 'a'.repeat(64) } }) };
    const host = { ...encryption, OPERATOR_REGISTRY: { getByName: () => ({
      resolveManagementExecution: async () => ({ ok: true, value: selection }) }) },
      OPERATOR_ACTIVITY: { getByName: () => ({ prepareAuthorized: async (intent: typeof prepared[number]['intent'],
        _context: unknown, invocation: string) => { prepared.push({ intent, invocation }); return { ok: true }; } }) },
    } as unknown as Env;
    return { prepared, host, selection };
  }
  it('REQ-OPERATOR-099: a private manual run cannot use a different owner or changed configuration after review', async () => {
    const f = configured();
    const { operatorOwnerKey } = await import('../../operators/browser-activity');
    const personalOwnerKey = await operatorOwnerKey(claims);
    Object.assign(f.selection.installation, { personalOwnerKey, revision: 3 });
    const start = (revision?: number) => prepareOperatorActivity({ installationId: 'configured-install', invocation: {}, revision },
      { human: claims, accessJwt: 'private.jwt' }, f.host);
    await expect(start()).rejects.toMatchObject({ statusCode: 409 });
    await expect(start(2)).rejects.toMatchObject({ statusCode: 409 });
    Object.assign(f.selection.installation, { personalOwnerKey: 'b'.repeat(64) });
    await expect(start(3)).rejects.toMatchObject({ statusCode: 404 });
    expect(f.prepared).toEqual([]);
    Object.assign(f.selection.installation, { personalOwnerKey });
    await start(3);
    expect(f.prepared).toMatchObject([{ intent: { expectedInstallationRevision: 3 } }]);
  });
  it('REQ-OPERATOR-099: a shared installation changed after review cannot prepare a manual run', async () => {
    const f = configured();
    const { id: installationId, revision } = f.selection.installation;
    f.selection.installation.revision++;
    await expect(prepareOperatorActivity({ installationId, invocation: {}, revision },
      { human: claims, accessJwt: 'private.jwt' }, f.host)).rejects.toMatchObject({ statusCode: 409 });
    expect(f.prepared).toEqual([]);
  });
  it('REQ-OPERATOR-016 AC2 /061 AC3/7: shared preparation carries the exact scheduler reservation and current management pins', async () => {
    const f = configured();
    f.selection.controlsRevision = 13;
    f.selection.installation.revision = 7;
    f.selection.operator.revision = 11;
    const reserved = 'reserved-timer-activity';
    const accepted: Array<{ intent: OperatorActivityPreparation; executionContext: OperatorExecutionContext;
      invocationJson: string; boundary: BoundaryActivityBinding | undefined; prospectiveAdmissionId: string | undefined }> = [];
    f.host.OPERATOR_ACTIVITY = { getByName: (id: string) => ({ prepareAuthorized: async (
      intent: OperatorActivityPreparation, executionContext: OperatorExecutionContext, invocationJson: string,
      boundary?: BoundaryActivityBinding, prospectiveAdmissionId?: string) => {
      if (id !== reserved || intent.activityId !== reserved) {
        return { ok: false, reason: 'admission-denied' };
      }
      accepted.push({ intent, executionContext, invocationJson, boundary, prospectiveAdmissionId });
      return { ok: true, phase: 'prepared' };
    } }) } as never;
    const result = await prepareOperatorActivity({ installationId: 'configured-install', invocation: {} },
      { human: claims, accessJwt: 'private.jwt' }, f.host, { activityId: reserved,
        expectedManagement: { controlsRevision: 13, installationRevision: 7,
          operatorRevision: 11, releaseId: 'release', bundleDigest: 'a'.repeat(64) } });
    expect(result.activityId).toBe(reserved);
    expect(accepted).toEqual([{ intent: expect.objectContaining({ activityId: reserved,
      installationId: 'configured-install', operatorId: 'renovate-dispatcher', expectedControlsRevision: 13,
      expectedInstallationRevision: 7, expectedRevision: 11, deadline: claims.expiresAt * 1000,
      intentDigest: await createOperatorIntentDigest('renovate-dispatcher', reserved, '{}') }),
    executionContext: expect.objectContaining({ activityId: reserved, operatorId: 'renovate-dispatcher',
      artifactDigest: 'a'.repeat(64), expiresAt: claims.expiresAt }), invocationJson: '{}',
    boundary: undefined, prospectiveAdmissionId: undefined }]);
    expect(result.startExpiresAt).toBeLessThanOrEqual(claims.expiresAt * 1000);
  });

  it.each(['manual', 'boundary'] as const)(
    'REQ-OPERATOR-016 AC2 /061 AC3: shared %s preparation does not require prospective authority', async mode => {
      const f = configured();
      const boundary = { repositoryId: 424242, pullRequest: 1300, contextDigest: 'f'.repeat(64),
        session: { bucket: 'owner-bucket', sessionId: 'asession01', generation: 3 } };
      const accepted: Array<{ activityId: string; invocationJson: string; boundary: BoundaryActivityBinding | undefined;
        prospectiveAdmissionId: string | undefined }> = [];
      f.host.OPERATOR_ACTIVITY = { getByName: () => ({ prepareAuthorized: async (
        intent: OperatorActivityPreparation, _context: OperatorExecutionContext, invocationJson: string,
        boundary?: BoundaryActivityBinding, prospectiveAdmissionId?: string) => {
        if (prospectiveAdmissionId !== undefined) return { ok: false, reason: 'admission-denied' };
        accepted.push({ activityId: intent.activityId, invocationJson, boundary, prospectiveAdmissionId });
        return { ok: true, phase: 'prepared' };
      } }) } as never;
      const result = await prepareOperatorActivity({ installationId: 'configured-install', invocation: {} },
        { human: claims, accessJwt: 'private.jwt' }, f.host,
        mode === 'boundary' ? { activityId: 'manual-boundary-activity', boundary } : undefined);
      expect(accepted).toEqual([{ activityId: result.activityId, invocationJson: '{}',
        boundary: mode === 'boundary' ? boundary : undefined, prospectiveAdmissionId: undefined }]);
      if (mode === 'boundary') expect(result.activityId).toBe('manual-boundary-activity');
      else expect(result.activityId).toMatch(/^[0-9a-f-]{36}$/);
      expect(result.startCapability).toMatch(/^[A-Za-z0-9_-]{43}$/);
    });

  it.each(['activityId', 'prospectiveAdmissionId', 'parentReservation', 'prospectiveAdmission', 'proof'] as const)(
    'REQ-OPERATOR-061 AC3: the strict browser preparation body rejects injected %s authority', async field => {
      for (const identity of [{ installationId: 'configured-install' }, { operatorId: 'renovate-dispatcher' }]) {
        const f = configured();
        await expect(prepareOperatorActivity({ ...identity, invocation: {},
          [field]: field === 'activityId' || field === 'prospectiveAdmissionId' ? 'caller-chosen'
            : { activityId: 'caller-chosen', prospectiveAdmissionId: 'caller-chosen' } },
        { human: claims, accessJwt: 'private.jwt' }, f.host)).rejects.toMatchObject({ statusCode: 400 });
        expect(f.prepared).toEqual([]);
      }
    });

  it('refuses inputs outside the approved application schema before reserving an Activity', async () => {
    const f = configured();
    f.selection.manifestJson = JSON.stringify({ ...JSON.parse(f.selection.manifestJson),
      inputSchema: { type: 'object', additionalProperties: false, properties: { ticket: { type: 'integer' } } } });
    for (const invocation of [{ ticket: '9' }, { ticket: 9, owner: 'forged' }]) {
      await expect(prepareOperatorActivity({ installationId: 'configured-install', invocation },
        { human: claims, accessJwt: 'private.jwt' }, f.host)).rejects.toMatchObject({ statusCode: 400 });
    }
    expect(f.prepared).toEqual([]);
  });

  it.each([{}, { repository: 'acme/updates' }, { repository: 'other/repo' },
    { repository: '' }, { repository: 'https://github.com/acme/updates' },
    { repository: 'acme/updates', pullRequest: 17 }, { repository: 'acme/updates', repetitionIntervalSeconds: 900 },
    { repository: 'acme/updates', automaticRuns: true }, { repository: 17 }, null, [], 'acme/updates'])(
    'pins opaque JSON input %j unchanged rather than interpreting application policy', async invocation => {
      const f = configured();
      const result = await prepareOperatorActivity({ installationId: 'configured-install', invocation },
        { human: claims, accessJwt: 'private.jwt' }, f.host);
      expect(f.prepared).toEqual([{ intent: expect.objectContaining({ activityId: result.activityId,
        intentDigest: await createOperatorIntentDigest('renovate-dispatcher', result.activityId, JSON.stringify(invocation)) }),
        invocation: JSON.stringify(invocation) }]);
    });
  it.each([{}, { renovate: { automaticRuns: true } }])(
    'leaves absent repository defaults to the application for configuration %j', async configuration => {
      for (const invocation of [{}, { repository: 'nikolanovoselec/komodo' }]) {
        const f = configured(configuration);
        await prepareOperatorActivity({ installationId: 'configured-install', invocation },
          { human: claims, accessJwt: 'private.jwt' }, f.host);
        expect(f.prepared.map(value => JSON.parse(value.invocation))).toEqual([invocation]);
      }
    });
  it('does not reinterpret legacy single-PR input as configured intent3', async () => {
    const f = configured({}, '2');
    await prepareOperatorActivity({ installationId: 'configured-install', invocation: { repository: 'other/repo', pullRequest: 17 } },
      { human: claims, accessJwt: 'private.jwt' }, f.host);
    expect(f.prepared.map(value => JSON.parse(value.invocation))).toEqual([{ repository: 'other/repo', pullRequest: 17 }]);
  });
  it('pins the reservation selection before preparation and never rewrites an already-prepared invocation after settings change', async () => {
    const f = configured();
    const authority = { human: claims, accessJwt: 'private.jwt' };
    await prepareOperatorActivity({ installationId: 'configured-install', invocation: {} }, authority, f.host);
    const original = structuredClone(f.prepared);
    f.selection.installation.revision++;
    f.selection.installation.configurationJson = JSON.stringify({ renovate: {
      repository: 'other/service', automaticRuns: true, repetitionIntervalSeconds: 7200 } });
    await expect(prepareOperatorActivity({ installationId: 'configured-install', invocation: { repository: 'acme/updates' } },
      authority, f.host, { activityId: 'reserved-old-generation', expectedManagement: { controlsRevision: 1,
        installationRevision: 2, operatorRevision: 1, releaseId: 'release', bundleDigest: 'a'.repeat(64) } }))
      .rejects.toMatchObject({ statusCode: 409 });
    expect(f.prepared).toEqual(original);
  });

});


describe('REQ-OPERATOR-058: session-independent managed Dispatcher preparation', () => {
  function managed(operatorCapabilities = ['fetch', 'inference'], installationCapabilities = ['fetch', 'inference']) {
    const prepared: Array<{ activityId: string; invocation: unknown }> = [];
    const selection = { controlsRevision: 1,
      operator: { operatorId: 'renovate-dispatcher', profile: 'dispatcher', revision: 1,
        invokers: { users: [claims.email], groups: [] }, policy: { capabilities: operatorCapabilities } },
      installation: { id: 'source-install', revision: 1, releaseId: 'release', enabled: true,
        configurationJson: '{}', policy: { capabilities: installationCapabilities, resourceProfileId: null } },
      release: { id: 'release', bundleDigest: 'a'.repeat(64) },
      manifestJson: JSON.stringify({ id: 'renovate-dispatcher', profile: 'dispatcher', intentVersion: '2',
        application: { controlVersion: 1 }, inputSchema: { type: 'object' }, outputSchema: { type: 'object' } }) };
    const host = { ...encryption,
      OPERATOR_REGISTRY: { getByName: () => ({ resolveManagementExecution: async () => ({ ok: true, value: selection }) }) },
      OPERATOR_ACTIVITY: { getByName: () => ({ prepareAuthorized: async (intent: { activityId: string }, _context: unknown, invocation: string) => {
        prepared.push({ activityId: intent.activityId, invocation: JSON.parse(invocation) }); return { ok: true };
      } }) },
    } as unknown as Env;
    return { host, prepared, selection };
  }

  it('REQ-OPERATOR-058: AC1 absent source permits independent managed inference preparation', async () => {
    const f = managed();
    const result = await prepareOperatorActivity({ installationId: 'source-install', invocation: { repository: 'owner/repo', pullRequest: 17 } },
      { human: claims, accessJwt: 'private.jwt' }, f.host);
    expect(f.prepared).toEqual([{ activityId: result.activityId, invocation: { repository: 'owner/repo', pullRequest: 17 } }]);
    expect(result.startCapability).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('REQ-OPERATOR-058: AC1 child sourceSession stays inert invocation data rather than Root authority', async () => {
    const f = managed();
    const invocation = { repository: 'owner/repo', pullRequest: 17,
      sourceSession: { sessionId: 'ownersession1', sessionGeneration: 3 } };
    const result = await prepareOperatorActivity({ installationId: 'source-install', invocation },
      { human: claims, accessJwt: 'private.jwt' }, f.host);
    expect(f.prepared).toEqual([{ activityId: result.activityId, invocation }]);
    expect(result.startCapability).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const original = structuredClone(f.prepared);
    await expect(prepareOperatorActivity({ installationId: 'source-install', invocation,
      sourceSession: invocation.sourceSession }, { human: claims, accessJwt: 'private.jwt' }, f.host))
      .rejects.toMatchObject({ statusCode: 400 });
    f.selection.operator.invokers.users = [];
    await expect(prepareOperatorActivity({ installationId: 'source-install', invocation }, { human: claims, accessJwt: 'private.jwt' }, f.host))
      .rejects.toMatchObject({ statusCode: 404 });
    expect(f.prepared).toEqual(original);
  });

  it.each([
    { operator: ['fetch', 'inference'], installation: ['fetch'] },
    { operator: ['fetch'], installation: ['fetch', 'inference'] },
    { operator: ['fetch'], installation: ['fetch'] },
  ])('REQ-OPERATOR-058: AC1 non-inference intersection %j retains source-free Dispatcher preparation', async policy => {
    const f = managed(policy.operator, policy.installation);
    const result = await prepareOperatorActivity({ installationId: 'source-install', invocation: { repository: 'owner/repo', pullRequest: 17 } },
      { human: claims, accessJwt: 'private.jwt' }, f.host);
    expect(f.prepared).toEqual([{ activityId: result.activityId, invocation: { repository: 'owner/repo', pullRequest: 17 } }]);
    expect(result.startCapability).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });
});
