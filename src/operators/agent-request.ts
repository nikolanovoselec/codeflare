/** Browser-bound Pi submissions. Only private creation grants carry authority or a scope. */
import { z } from 'zod';
import { SESSION_ID_PATTERN } from '../lib/constants';
import { getContainerId, getPersonalPiSession } from '../lib/container-helpers';
import { D1SessionRepository } from '../lib/session-repository';
import { isPiWebEligible } from '../container/pi-web';
import type { Env } from '../types';
import { applicationSetting, applicationWriteRepositories } from './application-configuration';
import { portalTool, type OperatorManifest } from './distribution';
import type { ManagementControls, ManagementExecutionSelection } from './registry';

export const requestHash = z.string().regex(/^[a-f0-9]{64}$/);
const generation = z.number().int().positive().safe();
const repository = z.string().max(201).regex(/^[a-z0-9_.-]+\/[a-z0-9_.-]+$/).refine(name =>
  name.split('/').every(part => part !== '.' && part !== '..'));
const repositories = z.array(repository).max(128);
const steps = ['install', 'configure', 'enable', 'test'] as const;
const githubSource = z.string().regex(/^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100}$/)
  .refine(value => !value.endsWith('.') && !value.endsWith('.git'));
const requestScope = z.strictObject({ through: z.enum(steps), inference: z.boolean(), repositories, githubSource: githubSource.optional(),
  writeRepositories: repositories, portalTools: z.array(portalTool).max(32),
  httpHosts: z.array(z.string().max(253).regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/)).max(128),
}).refine(value => value.writeRepositories.every(name => value.repositories.includes(name)));
// The browser's order is only a freshness fence. Identity, grant ID and expiry come from the parent.
export const submissionKey = z.string().regex(/^[1-9]\d{0,15}\.\d{16}\.[a-f0-9-]{36}$/)
  .refine(key => {
    const [sessionGeneration, sequence, nonce] = key.split('.');
    // A forged far-future cancellation must not fence this workspace for its entire lifetime.
    return Number.isSafeInteger(Number(sessionGeneration)) && Number.isSafeInteger(Number(sequence))
      && Number(sequence) <= (Date.now() + 60_000) * 1000 && z.uuid().safeParse(nonce).success;
  });
const destination = z.strictObject({ surface: z.enum(['chat', 'terminal']),
  conversation: z.string().regex(/^[a-zA-Z0-9](?:[a-zA-Z0-9_.-]{0,126}[a-zA-Z0-9])?$/) });
export const agentSubmission = z.strictObject({ generation, requestHash, submission: submissionKey });
export const requestGrant = agentSubmission.extend({ scope: requestScope,
  text: z.string().trim().min(1).max(4096).optional(), destination: destination.optional() })
  .refine(input => input.submission.startsWith(`${input.generation}.`) && !!input.text === !!input.destination);
export const agentBinding = z.strictObject({ id: z.uuid(), sessionId: z.string().regex(SESSION_ID_PATTERN),
  generation, bucket: z.string().min(1).max(512) });
export type AgentBinding = z.infer<typeof agentBinding>;
export type AgentScope = z.infer<typeof requestScope>;
export type AgentStep = typeof steps[number];
export interface AgentRequest extends AgentBinding {
  delivery?: { destination: z.infer<typeof destination>; claimed?: true; entryId?: string };
  requestHash: string; submission: string; scope: AgentScope; ciphertext: string; expiresAt: number; ownerKey: string; controlsRevision: number;
  revision: number; installationId?: string; build?: string; activityId?: string;
}
export function allowsStep(scope: AgentScope, step: AgentStep) {
  return steps.indexOf(scope.through) >= steps.indexOf(step);
}
export function matchesAgentSource(scope: AgentScope, { operator, release }: ManagementExecutionSelection) {
  if (!scope.githubSource) return operator.source.kind === 'local-build' && 'origin' in release.provenance && release.provenance.origin === 'local-build';
  return operator.source.kind === 'github-release' && operator.repositoryUrl === `https://github.com/${scope.githubSource}`
    && typeof operator.repositoryId === 'number' && operator.repositoryId === release.repositoryId && !!release.githubReleaseId
    && !('origin' in release.provenance) && !!operator.source.approvedWorkflow && operator.source.approvedWorkflow.id === release.provenance.workflowId
    && operator.source.approvedWorkflow.ref === release.provenance.workflowRef;
}
export function allowsPackage(scope: AgentScope, manifest: OperatorManifest, controls: ManagementControls) {
  const limits = controls.capabilityLimits?.private;
  return !!limits && manifest.requiredCapabilities.every(name => {
    if (name === 'inference') return scope.inference && limits.inference;
    if (name === 'fetch') return !!(scope.repositories.length && limits.githubRead || scope.httpHosts.some(host => limits.httpHosts.includes(host))
      || scope.portalTools.some(tool => limits.portalTools.includes(tool)));
    return scope.portalTools.includes(name) && limits.portalTools.includes(name);
  }) && (!manifest.application?.githubWriteRepositoriesPath || !!scope.writeRepositories.length && limits.githubWrite);
}
export function allowsSettings(scope: AgentScope, manifest: OperatorManifest, configuration: unknown) {
  const definition = manifest.application;
  if (definition?.schedule && applicationSetting(definition, configuration, definition.schedule.enabledPath) !== false) return false;
  if (!definition?.githubWriteRepositoriesPath) return true;
  const targets = applicationWriteRepositories(definition, configuration);
  return targets.length > 0 && targets.every(name => scope.writeRepositories.includes(name));
}

export interface AgentWorkspace { bucket: string; sessionId: string; email: string }
export async function assertAgentWorkspace(env: Env, ref: AgentWorkspace, generation: number) {
  const session = await new D1SessionRepository(env.USAGE_DB).getSession(ref.bucket, ref.sessionId);
  if (!session || session.ownerKey !== ref.bucket || session.sessionId !== ref.sessionId || session.lifecycleGeneration !== generation
    || session.lifecycleState !== 'running' || session.terminationIntentId || session.boundaryActivityId || !isPiWebEligible(session)) throw Error('Session changed');
  await assertAgentSession(env, { bucket: ref.bucket, sessionId: ref.sessionId, generation }, ref.email);
}

/** A generation belongs to one ordinary workspace, never to an Operator session. */
export async function assertAgentSession(env: Env, binding: Omit<AgentBinding, 'id'>, email: string) {
  const { bucket, sessionId, generation } = binding;
  const container = env.CONTAINER.getByName(getContainerId(bucket, sessionId));
  const current = await getPersonalPiSession(container, { bucket, sessionId, email }, true);
  if (current.generation !== generation) throw Error('Session changed');
}
