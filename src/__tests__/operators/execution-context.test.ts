/**
 * Protected execution-context contract: verified human capture, safe projection,
 * exact activity binding and same-owner reauthentication. This is cryptographic
 * parent-state evidence, not live Access eligibility or deployed revocation proof.
 */
import { describe, expect, it } from 'vitest';
import type { VerifiedHumanAccessClaims } from '../../lib/jwt';
import { authorizeDispatcherStep } from '../../operators/execution-context';
import { createOperatorExecutionContext, openOperatorExecutionAccess,
  projectOperatorExecution, reauthenticateOperatorExecution } from '../../operators/execution-context';

const env = { ENCRYPTION_KEY: btoa('e'.repeat(32)) };
const human = (overrides: Partial<VerifiedHumanAccessClaims> = {}): VerifiedHumanAccessClaims => ({
  subject: 'human-subject', email: 'human@example.test', issuer: 'https://access.example.test',
  audiences: ['operator-audience'], issuedAt: Math.floor(Date.now() / 1000) - 10,
  expiresAt: Math.floor(Date.now() / 1000) + 300, ...overrides,
});
const input = (overrides: Record<string, unknown> = {}) => ({ activityId: 'activity_1', operatorId: 'operator_1',
  artifactDigest: 'a'.repeat(64), policyDigest: 'b'.repeat(64), human: human(), accessJwt: 'signed.jwt.assertion', ...overrides });

describe('REQ-OPERATOR-230: current child step authority', () => {
  const step = { activityId: 'run-a', generation: 1, artifactDigest: 'a'.repeat(64), inputDigest: 'b'.repeat(64),
    delivery: 'delivery-a', scope: 'application' as const };
  const tool = { ...step, scope: 'tool' as const, assessmentId: 'assessment-a', taskId: 1 };

  it('narrows a research call to reads even with a write-enabled application', () => {
    expect(authorizeDispatcherStep(step, step, 'read')).toBe(true);
    expect(authorizeDispatcherStep(step, step, 'write')).toBe(true);
    expect(authorizeDispatcherStep(step, step, 'state')).toBe(true);
    expect(authorizeDispatcherStep(step, step, 'resolve')).toBe(true);
    expect(authorizeDispatcherStep(tool, tool, 'read')).toBe(true);
    for (const action of ['write', 'state', 'resolve', 'inference'] as const) {
      expect(authorizeDispatcherStep(tool, tool, action)).toBe(false);
    }
    expect(authorizeDispatcherStep(step, step, 'inference')).toBe(false);
    expect(authorizeDispatcherStep(tool, step, 'write')).toBe(false);
    expect(authorizeDispatcherStep(step, tool, 'read')).toBe(false);
  });

  it('cannot use a settled or substituted delivery for a later operation', () => {
    for (const changed of [{ generation: 2 }, { activityId: 'run-b' }, { artifactDigest: 'b'.repeat(64) },
      { delivery: 'delivery-b' }, { inputDigest: 'c'.repeat(64) }, { taskId: 2 }, { assessmentId: 'assessment-b' }]) {
      expect(authorizeDispatcherStep(tool, { ...tool, ...changed }, 'read')).toBe(false);
    }
    expect(authorizeDispatcherStep(step, null, 'write')).toBe(false);
    expect(authorizeDispatcherStep(tool, null, 'read')).toBe(false);
  });
});

describe('REQ-OPERATOR-003: protected verified execution context', () => {
  it('REQ-OPERATOR-061: seals bounded scheduling delegation with the original authority rather than public context fields', async () => {
    const request = { ...input(), human: human({ groups: ['verified-team'] }),
      delegation: { version: 1 as const, routingGroups: ['verified-route'] } };
    const context = await createOperatorExecutionContext(request, env);
    expect(await openOperatorExecutionAccess(context, env)).toEqual({ human: request.human,
      accessJwt: request.accessJwt, delegation: request.delegation });
    expect(projectOperatorExecution(context)).not.toHaveProperty('delegation');
    const ordinary = await createOperatorExecutionContext(input(), env);
    expect(await openOperatorExecutionAccess({ ...ordinary, delegation: request.delegation } as typeof ordinary, env))
      .not.toHaveProperty('delegation');
    const refreshed = await reauthenticateOperatorExecution(context, human({ groups: ['new-team'] }), 'fresh.jwt.assertion', env);
    expect(await openOperatorExecutionAccess(refreshed, env)).not.toHaveProperty('delegation');
  });

  it('REQ-OPERATOR-061: delegation cannot manufacture membership or extend the captured expiry', async () => {
    await expect(createOperatorExecutionContext({ ...input(), delegation: { version: 1, routingGroups: [] } }, env))
      .rejects.toThrow('Invalid operator execution authority');
    const original = human({ groups: [] });
    const context = await createOperatorExecutionContext({ ...input(), human: original,
      delegation: { version: 1, routingGroups: [] } }, env);
    expect(context.expiresAt).toBe(original.expiresAt);
    await expect(openOperatorExecutionAccess({ ...context, expiresAt: original.expiresAt + 1 }, env))
      .rejects.toThrow('protection');
    expect((await openOperatorExecutionAccess(context, env)).human.expiresAt).toBe(original.expiresAt);
  });

  it('encrypts Access authority for one activity and exposes only a safe immutable projection', async () => {
    const request = input();
    const context = await createOperatorExecutionContext(request, env);
    expect(context).toMatchObject({ schemaVersion: 1, activityId: 'activity_1', operatorId: 'operator_1',
      principal: 'operator', artifactDigest: 'a'.repeat(64), policyDigest: 'b'.repeat(64),
      owner: { subject: 'human-subject', email: 'human@example.test' } });
    expect(context.protectedAccessCiphertext).toMatch(/^v1:/);
    expect(JSON.stringify(context)).not.toContain('signed.jwt.assertion');
    expect(projectOperatorExecution(context)).not.toHaveProperty('protectedAccessCiphertext');
    expect(await openOperatorExecutionAccess(context, env)).toEqual({ human: request.human, accessJwt: request.accessJwt });
  });

  it('binds ciphertext to the exact activity and fails closed without protected storage', async () => {
    const context = await createOperatorExecutionContext(input(), env);
    await expect(openOperatorExecutionAccess({ ...context, activityId: 'activity_2' }, env)).rejects.toThrow('protection');
    await expect(createOperatorExecutionContext(input(), {})).rejects.toThrow('protection');
    await expect(openOperatorExecutionAccess(context, { ENCRYPTION_KEY: btoa('x'.repeat(32)) })).rejects.toThrow('protection');
  });

  it('rejects malformed, expired and caller-invented execution identities before encryption', async () => {
    for (const override of [
      { activityId: '../activity' }, { operatorId: '' }, { artifactDigest: 'A'.repeat(64) },
      { policyDigest: 'short' }, { human: human({ expiresAt: Math.floor(Date.now() / 1000) - 1 }) },
      { accessJwt: '' }, { accessJwt: 'x'.repeat(65537) },
    ]) await expect(createOperatorExecutionContext(input(override), env)).rejects.toThrow();
  });

  it.each(['principal', 'bucket', 'policy'])('refuses child-supplied %s rather than minting execution authority', async field => {
    const original = await createOperatorExecutionContext(input(), env);
    await expect(createOperatorExecutionContext(input({ [field]: 'child-selected-authority' }), env))
      .rejects.toThrow('Invalid operator execution authority');
    expect(await openOperatorExecutionAccess(original, env)).toMatchObject({
      human: { subject: 'human-subject', email: 'human@example.test' }, accessJwt: 'signed.jwt.assertion' });
    expect(projectOperatorExecution(original)).toMatchObject({ principal: 'operator', owner: { email: 'human@example.test' },
      policyDigest: 'b'.repeat(64) });
  });

  it('allows only the same human and issuer to replace authority without changing pinned identities', async () => {
    const context = await createOperatorExecutionContext(input(), env);
    const renewed = human({ issuedAt: human().issuedAt + 30, expiresAt: human().expiresAt + 300 });
    const next = await reauthenticateOperatorExecution(context, renewed, 'renewed.jwt.assertion', env);
    expect(projectOperatorExecution(next)).toEqual({ ...projectOperatorExecution(context), expiresAt: renewed.expiresAt });
    expect(await openOperatorExecutionAccess(next, env)).toEqual({ human: renewed, accessJwt: 'renewed.jwt.assertion' });
    for (const candidate of [human({ subject: 'other' }), human({ email: 'other@example.test' }),
      human({ issuer: 'https://other.example.test' }), human({ audiences: ['other-audience'] })]) {
      await expect(reauthenticateOperatorExecution(context, candidate, 'renewed.jwt.assertion', env)).rejects.toThrow('owner');
    }
  });

  it('does not accept ciphertext from the ordinary plaintext fallback', async () => {
    const context = await createOperatorExecutionContext(input(), env);
    await expect(openOperatorExecutionAccess({ ...context, protectedAccessCiphertext: 'plaintext-token' }, env))
      .rejects.toThrow('protection');
  });
});
