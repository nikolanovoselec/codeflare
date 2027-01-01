/// <reference types="@cloudflare/vitest-plugin/types" />
import { createHash } from 'node:crypto';
import { env, runInDurableObject } from 'cloudflare:test';
import { expect, it } from 'vitest';
import { OperatorActivity } from '../../operators/activity';
import { receiptCorrelation } from '../../operators/dispatcher-public-diagnostics';

const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const ownerKey = digest('owner'), installationId = 'private-installation';

// One persisted assessment and its consuming application step. No child, provider or external I/O.
async function repairable(options: {
  owner?: string; installation?: string; personalOwnerKey?: string; capabilities?: string[];
  status?: 'running' | 'unknown' | 'completed' | 'failed';
  method?: 'GET' | 'POST'; unresolved?: boolean; failedAssessment?: boolean;
} = {}) {
  const namespace = (env as unknown as { OPERATOR_ACTIVITY: DurableObjectNamespace }).OPERATOR_ACTIVITY;
  const activityId = `repair-${crypto.randomUUID()}`;
  return runInDurableObject(namespace.getByName(activityId), async (_, ctx) => {
    const activity = new OperatorActivity(ctx, env as unknown as ConstructorParameters<typeof OperatorActivity>[1]);
    await activity.lifecycle.start();
    const binding = { generation: 1, artifactDigest: digest('build'), inputDigest: digest('input') };
    const selection = { installation: { id: installationId, personalOwnerKey: options.personalOwnerKey ?? ownerKey },
      release: { bundleDigest: binding.artifactDigest, requestedCapabilities: options.capabilities ?? ['fetch'] } };
    const admission = { phase: 'queued', ownerKey, intent: { activityId, installationId, intentDigest: binding.inputDigest },
      receipt: { activityId, installationId, intentDigest: binding.inputDigest, selection },
      drive: { generation: 1, status: options.status ?? 'failed', checkpoint: null, result: null } };
    const receipt = { id: `${activityId}.${digest('assessment')}`, requestId: 'original', submissionId: 1 };
    const delivery = { token: 'consumer', ordinal: 2 };
    const settlement = options.failedAssessment ? { status: 'failed', reason: 'model_error' }
      : { status: 'answered', assessment: { ready: true } };
    // Until the consumer commits its decision the proof still says no writes. The journal
    // must independently account for a completed POST in this window.
    const proof = { ...binding, version: 1, activityId, ownerKey, receipt, terminalAt: Date.now(),
      delivery: { ordinal: 1, digest: digest(receipt.requestId) }, noExternalWrites: true,
      ...(options.failedAssessment ? { outcome: 'failed', reason: 'model_error' } : { outcome: 'completed' }) };
    const request = { method: options.method ?? 'GET', url: 'https://api.github.com/repos/acme/project/issues/1/comments' };
    const response = { status: 200, contentType: 'application/json', body: '{"id":1}' };
    await ctx.storage.put({ admission,
      'dispatcher:lease': { ...binding, hosting: 'application', status: 'running', receipt,
        application: { version: 1, delivery, settlement, settlementDigest: digest(JSON.stringify(settlement)) } },
      [`dispatcher:application-delivery:1:${proof.delivery.digest}`]: proof,
      'dispatcher:journal': { generation: 1, count: 1, nextOrdinal: 1, unresolved: options.unresolved ? 1 : 0 },
      'dispatcher:operation:1:comments': { generation: 1, ordinal: 0, request, requestDigest: digest(JSON.stringify(request)),
        step: { ...binding, scope: 'application', activityId, delivery: delivery.token }, consumed: receiptCorrelation(receipt, receipt),
        ...(options.unresolved ? { phase: 'unknown' } : { phase: 'completed', responseDigest: digest(response.body) }) },
      ...(options.unresolved ? {} : { 'dispatcher:response:comments': response }),
    });
    const before = structuredClone(await ctx.storage.list());
    const result = await activity.agentTestRepairable(options.owner ?? ownerKey, options.installation ?? installationId);
    expect(await ctx.storage.list()).toEqual(before);
    return result;
  });
}

it('REQ-OPERATOR-233 AC6: permits repair of a failed private test with only a completed read', async () => {
  expect(await repairable()).toBe(true);
});

it('REQ-OPERATOR-241 AC5: refuses repair with an unresolved read', async () => {
  expect(await repairable({ unresolved: true })).toBe(false);
});

it('REQ-OPERATOR-241 AC5: refuses repair after a completed external write', async () => {
  expect(await repairable({ method: 'POST' })).toBe(false);
});

it('REQ-OPERATOR-241 AC5: refuses repair when a verified failed assessment requires attention', async () => {
  expect(await repairable({ failedAssessment: true })).toBe(false);
});

it('REQ-OPERATOR-233 AC6: refuses repair for a different owner, personal pin owner or installation', async () => {
  expect(await repairable({ owner: digest('other') })).toBe(false);
  expect(await repairable({ personalOwnerKey: digest('other') })).toBe(false);
  expect(await repairable({ installation: 'other-installation' })).toBe(false);
});

it('REQ-OPERATOR-241 AC5: refuses repair for running, unknown and completed tests', async () => {
  for (const status of ['running', 'unknown', 'completed'] as const) {
    expect(await repairable({ status }), status).toBe(false);
  }
});

it('REQ-OPERATOR-233 AC6: a read-only journal cannot establish safe repair for an MCP-capable build', async () => {
  expect(await repairable({ capabilities: ['fetch', 'mcp:research:lookup'] })).toBe(false);
});
