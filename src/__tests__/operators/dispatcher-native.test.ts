import { describe, expect, it, vi } from 'vitest';
import type { Env } from '../../types';
import type { DispatcherApplication } from '../../operators/distribution';
import { OperatorRuntimeCapability } from '../../operators/operator-runtime-capability';
import { diagnosticClientSource, invokeDispatcherChild } from '../../operators/dispatcher-child';
import { clientSource } from '../../../scripts/operator-package/dispatcher-runtime.mjs';

const activityId = 'dispatcher-activity';
const generation = 4;
const headSha = 'a'.repeat(40);

type RuntimePlan = {
  activityId: string;
  deadline: number;
  invocationJson: string;
  receipt: { operatorId: string; profile: 'dispatcher'; artifactDigest: string; policyJson: string };
};

function fixture(planOverrides: Partial<RuntimePlan> = {}) {
  const plan: RuntimePlan = {
    activityId, deadline: Date.now() + 60_000,
    invocationJson: JSON.stringify({ repository: 'owner/repository', pullRequest: 17, headSha }),
    receipt: { operatorId: 'renovate-dispatcher', profile: 'dispatcher', artifactDigest: 'b'.repeat(64), policyJson: '{"capabilities":["renovate"]}' },
    ...planOverrides,
  };
  const activity = { getRuntimePlan: async () => plan };
  const env = { OPERATOR_ACTIVITY: { getByName: () => activity } } as unknown as Env;
  const capability = new OperatorRuntimeCapability(
    { props: { activityId, generation } } as unknown as ExecutionContext, env,
  );
  const request = (path = '/v1/dispatcher/renovate', method = 'POST', body: unknown = {
    repository: 'owner/repository', pullRequest: 17, headSha,
  }) => new Request(`https://operator.internal${path}`, {
    method,
    ...(method === 'POST' ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
  });
  return { capability, request };
}

// Mock capability coverage only. Native Flue proof lives in loader-runtime.test.ts.
// Valid managed application refusal/no-I/O is exercised in renovate-dispatcher.test.ts.
// Domain execution belongs to codeflare-operator-dispatcher/test/renovate/admission-assessment.test.ts.
describe('REQ-OPERATOR-048: Dispatcher mocked capability contract', () => {
  it('refuses the retired Dispatcher controller on a legacy receipt without producing an assessment', async () => {
    const { capability, request } = fixture();

    const response = await capability.fetch(request());

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({ error: 'Capability unavailable', code: 'OPERATOR_CAPABILITY_DENIED', activityId, generation });
  });

  it('denies profile substitutions, session/container requests, and mutation paths at the mocked capability boundary', async () => {
    const { capability, request } = fixture();
    const attempts = [
      request('/v1/dispatcher/renovate', 'POST', { repository: 'owner/repository', pullRequest: 17, headSha, profile: 'conductor' }),
      request('/v1/dispatcher/renovate', 'POST', { repository: 'owner/repository', pullRequest: 17, headSha, sessionId: 'session-1' }),
      request('/v1/dispatcher/renovate', 'POST', { repository: 'owner/repository', pullRequest: 17, headSha, mutation: { method: 'PATCH' } }),
      request('/v1/dispatcher/session', 'POST', {}),
    ];

    for (const attempt of attempts) expect((await capability.fetch(attempt)).status).toBe(403);
  });
});

describe('REQ-OPERATOR-018: retired Gate 1 execution', () => {
  it('denies an old prepared fixture receipt without constructing a session', async () => {
    const activity = { getRuntimePlan: async () => ({ activityId: 'old-gate1',
      receipt: { operatorId: 'codeflare-gate1-fixture' },
      invocationJson: '{"resources":{"session":{"profileId":"gate1-pi-file-v1"}}}',
    }) };
    const env = { OPERATOR_ACTIVITY: { getByName: () => activity } } as unknown as Env;
    const runtime = new OperatorRuntimeCapability(
      { props: { activityId: 'old-gate1', generation: 1 } } as unknown as ExecutionContext, env);
    expect((await runtime.fetch(new Request('https://operator.internal/v1/fixture'))).status).toBe(403);
  });
});

describe('REQ-OPERATOR-048: private Dispatcher Loader', () => {
  it('gives each step one fresh scoped capability and denies direct outbound', async () => {
    const bundle: DispatcherApplication = { schemaVersion: 3, sourceCommit: 'a'.repeat(40),
      compatibilityDate: '2026-09-10', compatibilityFlags: ['nodejs_compat'], mainModule: 'app.js',
      modules: { 'app.js': { js: 'export default {}' } } };
    const received: unknown[] = [];
    const loader = { load: (code: unknown) => ({ getEntrypoint: () => ({ fetch: async (request: Request) => {
      received.push({ code, body: await request.json(), authorization: request.headers.get('authorization') });
      return Response.json({});
    } } as unknown as Fetcher) }) };
    const grants = [{ fetch: vi.fn() }, { fetch: vi.fn() }];
    for (const [step, grant] of grants.entries()) await invokeDispatcherChild(loader, bundle, grant as unknown as Fetcher, { step });
    expect(received).toEqual(grants.map((grant, step) => ({ body: { step }, authorization: null,
      code: { mainModule: bundle.mainModule, compatibilityDate: bundle.compatibilityDate,
        modules: { ...bundle.modules, 'codeflare-dispatcher-v1.js': { js: diagnosticClientSource },
          'codeflare+dispatcher-v1.js': { js: clientSource } },
        compatibilityFlags: bundle.compatibilityFlags, env: { OPERATOR: grant }, globalOutbound: null } })));
  });
});
