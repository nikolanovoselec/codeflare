/**
 * Deployment-local registration and admission authority
 * JSON validation and RPC-safe contracts precede the Durable Object. Methods are grouped as secrets,
 * distribution, registration/policy projections, approval/enablement and immutable admission receipts.
 * Transactions own revision/order decisions; callers own human authorization and network work.
 * Public projections explicitly exclude ciphertext. This object is never a child Worker binding.
 * See sdd/spec/operators.md and documentation/lanes/operators.md for acceptance boundaries.
 */
import { DurableObject } from 'cloudflare:workers';
import { createOperatorWebhookKey, openOperatorSecret, sealOperatorSecret } from './protected-secrets';
import { parseOperatorManifest, parsePinnedOperatorManifest, parseDispatcherApplication, validateDispatcherManifest,
  validateDispatcherData, validateOperatorEndpoint, type OperatorManifest } from './distribution';
import { AppError, ValidationError } from '../lib/error-types';
import { LOCAL_PACKAGE_ENDPOINT, type PrivatePackage } from './private-package';
import { allowsPackage, allowsSettings, allowsStep, matchesAgentSource, type AgentBinding, type AgentRequest, type AgentStep } from './agent-request';
import { AgentProposalStore, type ProposalMessage, type ProposalPoll, type ProposalRef } from './agent-proposal-store';
import type { PrivateGithubPackage } from './github-release-management';
import { catalogUpdateCandidate, type CatalogUpdateCommand, type CatalogUpdatePin, type CatalogUpdateResult } from './catalog-update';
import { assessCatalogUpdate } from './catalog-update-safety';
import { canDelegateCatalogReview, catalogReviewRequest, type AutomaticReview, type CatalogReviewRequest } from './catalog-review';
import { catalogPermissions, packageAccess, packageFingerprint, packageHash, packageSource, submittedPackage, submissionChanges,
  type GithubSubmissionCommand, type ReviewCommand, type SubmissionActor, type SubmissionCommand, type SubmissionFacts,
  type SubmissionRecord } from './catalog-submission';
import { PI_REASONING_LEVELS, isPiReasoningLevel, type PiReasoningLevel } from '../lib/reasoning-profiles';
import { createLogger } from '../lib/logger';
import { capabilityLimitsSchema, inferencePolicySchema, limitsWithinEnvironment, parseOperatorPolicy,
  sourceRestriction, type OperatorCapabilityLimits, type OperatorPolicy, type OperatorSourceLimits } from './policy';
import { MAX_SOURCE_RESPONSE_BYTES, sourceResponseBytes as effectiveSourceResponseBytes } from './dispatcher-source-limits';
import { submissionAttemptLimit as effectiveSubmissionAttemptLimit } from './dispatcher-submission-limits';
import { inferenceRequestBytes as effectiveInferenceRequestBytes } from './dispatcher-inference-limits';
import { dispatcherOperationLimit as effectiveOperationLimit } from './dispatcher-operation-limits';
import { dispatcherCapacities, dispatcherCapacityKeys, pickDispatcherCapacities, validDispatcherCapacities,
  type DispatcherCapacityPolicy } from './dispatcher-capacity-limits';
import { dispatcherCapacityPolicySchema } from './dispatcher-capacity-schema';
import type { OperatorBrowserSummary } from './browser-activity';
import type { BoundaryActionBinding } from './boundary-action-trust';
import type { OperatorExecutionAuthority } from './execution-context';
import { z } from 'zod';
import { ApplicationStateStore, ApplicationStateError, applicationStateLocations, sameCoordinationScope,
  type ApplicationCoordinationScope, type ApplicationStateBinding, type ApplicationStateRequest } from './application-state';
import { hasApplicationWorkflow, sameApplicationValue, type RuntimeApplicationStateBinding, type ApplicationExecutionAuthority,
  type ApplicationCoordinationAuthority, type ApplicationCoordinationFacts, type ApplicationExecutionRequest, type ApplicationExecutionFacts, type ApplicationExecutionRetirement } from './application-workflow';
import { applicationWriteRepositories } from './application-configuration';
import { activateApplicationSchedule as activateSchedule, applicationScheduleStatus as scheduleStatus, retirePersonalSchedule, runApplicationSchedules } from './application-schedule';
import { canInvokeOperator, canManageOperator, inOperatorAudience, operatorRights, type OperatorAudience, type OperatorPermissions } from '../lib/access';
import { activePersonalAccount, operatorDeployment } from '../lib/operator-identity';
import { callApplicationRecovery, inspectRecoveryRecord, recoveryInventoryPage, applicationRecoveryPrefix,
  recoveryDigest, releaseApplicationState, recoveryEntries, parseRecoveryCursor, type RecoveryInspection, type RecoveryFactsRequest, type RecoveryFacts } from './application-recovery';
import { createRawCapture, createOwnerRawCaptureStorage, type RawCaptureBinding, type RawCaptureReceipt } from './raw-capture-storage';
import type { VerifiedHumanAccessClaims } from '../lib/jwt';
import { operatorOwnerKey } from './browser-activity';
import type { Env } from '../types';
import { requireOwnerRawReader, parseOwnerRawReadRequest, readOwnerRawCapturePage, ownerRawReadUnavailable,
  type OwnerRawReadCredential, type OwnerRawReadRequest } from './raw-capture-read';

const workingActivity = (status: OperatorBrowserSummary['executionStatus']): boolean =>
  status === 'queued' || status === 'running' || status === 'waiting'
  || status === 'cancel-requested' || status === 'unknown';

/** Marking read rotates the receipt, so old per-run markers need no scan or rewrite. */
interface RunNotices {
  receipt?: string;
  pending: string[];
  outstanding: number;
  revision: number;
}
function attentionReason(item: OperatorBrowserSummary) {
  if (!item.attention && !item.authFailure && item.executionStatus !== 'failed'
    && !item.resultSummary?.deferred && !item.resultSummary?.unknown) return;
  return packageHash(JSON.stringify([item.executionStatus, item.attention, item.authFailure,
    item.resultSummary?.deferred, item.resultSummary?.unknown]));
}

/** RPC carries bounded JSON text rather than recursively serialized schema types. */
function normalizePolicyJson(json: string): string {
  try {
    if (new TextEncoder().encode(json).byteLength > 64 * 1024) throw new Error('Oversized policy');
    return JSON.stringify(parseOperatorPolicy(JSON.parse(json)));
  } catch {
    throw new ValidationError('Invalid operator execution policy');
  }
}

/** Validate the RPC envelope while retaining the existing strict manifest parser. */
function validateManifestJson(json: string, endpoint: string, operatorId?: string): OperatorManifest {
  try {
    if (new TextEncoder().encode(json).byteLength > 64 * 1024) throw new Error('Oversized manifest');
    const manifest = JSON.parse(json);
    const { url, ...artifact } = manifest.artifact;
    const approved = parseOperatorManifest(JSON.stringify({ ...manifest, artifact }), endpoint);
    if ((operatorId !== undefined && approved.id !== operatorId) || approved.artifact.url !== url) throw new Error('Mismatched manifest');
    return approved;
  } catch {
    throw new ValidationError('Operator manifest does not match registration');
  }
}

/** Safe registration projection; protected credentials and metadata are stored separately. */
export interface OperatorRegistrationState {
  operatorId: string;
  revision: number;
  enabled: boolean;
  approvedArtifactDigest: string | null;
}

interface OperatorAdminDetail {
  registration: OperatorRegistrationState;
  endpoint: string | null;
  connectionSecretConfigured: boolean;
  webhookKeyConfigured: boolean;
  discoveredManifestJson: string | null;
  approvedManifestJson: string | null;
  policyJson: string | null;
}

export interface OperatorAdmissionRequest {
  operatorId: string;
  activityId: string;
  intentDigest: string;
  expectedRevision: number;
  /** Absolute milliseconds, bounded by verified human expiry by the caller. */
  deadline: number;
}

export interface OperatorAdmissionReceipt extends OperatorAdmissionRequest {
  artifactDigest: string;
  admittedAt: number;
  /** Pinned when admission uses a metadata-approved registration. */
  manifestJson?: string;
  policyJson?: string;
}

export interface OperatorExecutionSelection {
  operatorId: string;
  revision: number;
  artifactDigest: string;
  manifestJson: string;
  policyJson: string;
}

interface ProtectedDistribution {
  endpoint: string;
  connectionSecretCiphertext: string;
}

export type ManagementOperatorProfile = 'conductor' | 'dispatcher';
export type ManagementOperatorRealm = 'internal' | 'external';
export interface ManagementGrant { users: string[]; groups: Array<{ issuer: string; id: string }> }
export interface ManagementPolicy { capabilities: string[]; resourceProfileId: string | null; sourceResponseBytes?: number;
  /** Omission preserves legacy managed-only inference; native requires explicit approval at both scopes. */
  inference?: OperatorPolicy['inference'];
}
interface ManagementOperatorPolicy extends ManagementPolicy, DispatcherCapacityPolicy { inferenceRequestBytes?: number; submissionAttemptLimit?: number; operationLimit?: number; loggingEnabled?: boolean }
/** Local sources are server-derived and can never collide with a GitHub repository number. */
export type OperatorSourceId = number | `local-${string}`;
export interface ManagementRelease {
  id: string; operatorId: string; githubReleaseId?: number; sourceCommit: string;
  manifestDigest: string; bundleDigest: string; interfaceVersion: 1; approved: boolean;
  repositoryId: OperatorSourceId; sourceRevision: number; coreVersion: string; intentVersion: string;
  requestedCapabilities: string[];
  /** Set by verified package intake, never inferred from an old enabled flag. */
  applicationVersion?: 3;
  /** Verified GitHub release metadata. Absent on records acquired before display metadata was retained. */
  tagName?: string; publishedAt?: string;
  /** Projected display facts and administrator publication eligibility, never part of immutable release identity. */
  name?: string; description?: string; valid?: boolean;
  /** Bounded manifest JSON stays text across RPC, like configurationJson and manifestJson. */
  applicationJson?: string;
  assets: Array<{ id: number; name: string; digest: string }>;
  provenance: { origin: 'local-build'; compilerCommit: string; workflowId?: never; workflowRef?: never }
    | { compilerCommit?: string; workflowId: number; workflowRef: string; runId: number; runAttempt: number; artifactId: number; artifactDigest: string };
}
export interface ManagementReleaseCandidate { release: ManagementRelease; manifestJson: string; bundleBytes: Uint8Array }
export interface ManagementControls {
  revision: number; managers: ManagementGrant; permissions?: OperatorPermissions;
  capabilityLimits?: OperatorCapabilityLimits;
  localCompilerCommit?: string | null;
  ceiling: { capabilities: string[]; resourceProfileIds: string[]; sourceResponseBytes?: number };
  /** Target repository trust, never the operator package's approved build workflow. */
  boundaryActions?: Array<Omit<BoundaryActionBinding, 'controlsRevision'>>;
}

export interface BoundaryPreparation {
  repositoryId: number; pullRequest: number; contextDigest: string; ownerKey: string;
  /** Authenticated PR base and exact configured binding frozen at reservation. */
  protectedRef: string;
  roundGeneration?: number;
  installationId: string; operatorId: string; deadline: number; activityId: string; phase: 'pending' | 'prepared' | 'claimed';
  revision: { head: string; base: string; mergeBase: string };
  controlsRevision: number; installationRevision: number; operatorRevision: number;
  releaseId: string; bundleDigest: string; workflowId: number; workflowDigest: string;
  /** Signed workflow commit captured with the one-time Action claim; legacy claims cannot prepare packets. */
  claimedWorkflowSha?: string;
  session: { bucket: string; sessionId: string; generation: number };
}
export type BoundaryPublicationInput = {
  repositoryId: number; pullRequest: number; head: string; base: string; mergeBase: string;
  workflowId: number; runId: number; runAttempt: number; activityId: string;
  contextDigest: string; sessionGeneration: number; activityGeneration: number;
  effect: 'artifact' | 'comment' | 'check'; digest: string;
};
export type BoundaryPublicationReceipt = { status: 'pending' | 'published'; digest: string; externalId?: number };
type BoundaryPublicationOutcome = { status: 'new' | 'pending' | 'published' | 'stale' | 'conflict'; externalId?: number };
export interface ManagementAuthority { operatorRevision: number; controlsRevision: number; expiresAt: number }
export interface CatalogPublication {
  releaseId: string; bundleDigest: string; manifestDigest: string; audience: OperatorAudience; revision: number;
}
export interface PublicationCommand extends Omit<CatalogPublication, 'revision'> {
  revision: number; controlsRevision: number; publicationRevision: number;
}
interface CatalogWithdrawal {
  revision: number; controlsRevision: number; count: number; fingerprint: string;
}
interface CatalogListingCommand extends CatalogWithdrawal { action: 'remove' | 'restore' }
interface CatalogUpdate {
  releaseId: string; version: string; fromReleaseId: string; fromPublicationRevision: number;
}
interface CatalogCard {
  operatorId: string; releaseId: string; revision: number; controlsRevision: number; publicationRevision: number;
  update?: CatalogUpdate;
  name: string; packageName?: string; description: string; version: string; bundleDigest: string; repositoryUrl: string;
  permissions: string[]; destinations: string[]; setup: string[];
  limits: { automatic: boolean; operationLimit: number; sourceResponseBytes: number; inferenceRequestBytes?: number };
  installed: { id: string; revision: number; releaseId: string; version: string; permissions: string[] } | null;
}
export interface ManagementAdmissionRequest {
  installationId: string; activityId: string; intentDigest: string;
  expectedInstallationRevision: number; expectedOperatorRevision: number; expectedControlsRevision: number; deadline: number;
}
export interface ManagementExecutionSelection {
  sourceLimits?: OperatorSourceLimits;
  reviewManagers?: OperatorAudience;
  installation: ManagementInstallation; operator: ManagementOperatorProjection; release: ManagementRelease; manifestJson: string; controlsRevision: number;
}
export interface ManagementAdmissionReceipt extends ManagementAdmissionRequest {
  admittedAt: number; selection: ManagementExecutionSelection;
}

export interface ManagementCatalogQuery {
  email: string; issuer: string; groups: string[]; platformAdmin: boolean; limit: number; cursor: string | null;
  profile?: string; realm?: string; state?: string; search?: string; removed?: boolean;
  /** Activity reads may include invokers, without expanding the management catalog. */
  includeInvokers?: boolean; managersEligible?: boolean; useEligible?: boolean;
}
// Shared management projections must filter *before* pagination, even for admins.
// A JSON null or otherwise malformed owner is not a legacy central installation.
const centralInstallation = "json_type(data, '$.personalOwnerKey') IS NULL";
// Only approved copies have both a review and an isolated release under the Catalog identity.
const approvedCopies = `FROM operator_submissions s JOIN operator_releases r ON r.id=s.id AND r.operator_id=s.operator_id
  WHERE json_extract(s.data,'$.status')='approved' AND json_type(s.data,'$.approval')='object'`;
// Approval order and the latest audience are not release chronology. Local builds have no GitHub timestamp.
const approvalOrder = "ORDER BY julianday(json_extract(r.data,'$.publishedAt')) DESC, s.rowid DESC";
const centralDefinition = "json_type(c.data,'$.catalogOnly') IS NULL";
const administratorDefinition = `(${centralDefinition} OR (json_type(c.data,'$.catalogOnly')='true'
  AND EXISTS (SELECT 1 ${approvedCopies} AND s.operator_id=c.id)))`;
// Only use with alias p. Compare identities before counting, searching or choosing a cursor.
const publicationAudience = `(json_extract(p.data, '$.audience.mode')='everyone' OR (json_extract(p.data, '$.audience.mode')='selected' AND (
  EXISTS (SELECT 1 FROM json_each(p.data, '$.audience.users') WHERE value=?) OR
  EXISTS (SELECT 1 FROM json_each(p.data, '$.audience.groups') g WHERE json_extract(g.value, '$.issuer')=?
    AND json_extract(g.value, '$.id') IN (SELECT value FROM json_each(?))))))`;
function publicationPrincipals(human: { email: string; issuer: string; groups?: readonly string[] }) {
  return [human.email.trim().toLowerCase(), human.issuer, JSON.stringify(human.groups ?? [])];
}
function installationVisibleTo(installation: ManagementInstallation, ownerKey?: string): boolean {
  return !Object.hasOwn(installation, 'personalOwnerKey') || (typeof ownerKey === 'string'
    && /^[a-f0-9]{64}$/.test(ownerKey) && installation.personalOwnerKey === ownerKey);
}

export interface ManagementInstallation {
  /** Private parent binding; absence preserves central management and invocation ACLs. */
  personalOwnerKey?: string;
  /** Only a server-created, owner-bound Catalog installation can use the publication audience. */
  catalog?: true;
  id: string; operatorId: string; name: string; releaseId: string | null;
  revision: number; enabled: boolean; policy: ManagementPolicy;
  /** JSON object bytes cross the Durable Object RPC boundary as a string. */
  configurationJson: string;
  /** Absent means inherit the execution owner's saved Pi reasoning preference. */
  piReasoningOverride?: PiReasoningLevel;
  approvedSourceRevision: number | null;
}
interface ManagementOperatorState {
  id: string; revision: number; repositoryUrl: string; repositoryId: OperatorSourceId;
  displayName?: string;
  /** Independent of the execution revision: listing changes must not invalidate shared automation. */
  catalogListing?: { removed: boolean; revision: number };
  privateOwnerKey?: string;
  /** Reviewed packages are not central registrations and never hold a registration PAT. */
  catalogOnly?: true;
  githubPatCiphertext: string; profile: ManagementOperatorProfile; realm: ManagementOperatorRealm;
  managers: ManagementGrant; invokers: ManagementGrant;
  policy: ManagementOperatorPolicy; approvedWorkflow: { id: number; ref: string } | null;
  sourceRevision: number;
}
export interface ManagementOperatorProjection {
  useAudience?: OperatorAudience; scheduleAudience?: OperatorAudience; catalogAudience?: OperatorAudience;
  id: string; operatorId: string; revision: number; repositoryUrl: string; repositoryId: OperatorSourceId;
  name?: string; displayName?: string; description?: string; installedGithubReleaseId?: number; installedTagName?: string; installedPublishedAt?: string; installationCount?: number;
  profile: ManagementOperatorProfile; realm: ManagementOperatorRealm; enabled: boolean;
  managers: ManagementGrant; invokers: ManagementGrant; policy: ManagementOperatorPolicy;
  source: { kind: 'local-build'; credentialConfigured: false; approvedWorkflow: null }
    | { kind: 'github-release'; repositoryUrl: string; repositoryId: number;
    credentialConfigured: boolean; approvedWorkflow: { id: number; ref: string } | null };
}
type ManagementAcquisition = ManagementOperatorState & { repositoryId: number; approvedWorkflow: { id: number; ref: string } };

function managementProjection(value: ManagementOperatorState, enabled = false): ManagementOperatorProjection {
  // Older catalog rows retain retired limits. Project the current contract without rewriting stored grants.
  const { capabilities, resourceProfileId, inference, sourceResponseBytes, inferenceRequestBytes,
    submissionAttemptLimit, operationLimit, loggingEnabled } = value.policy;
  return {
    id: value.id, operatorId: value.id, revision: value.revision, repositoryUrl: value.repositoryUrl,
    repositoryId: value.repositoryId, profile: value.profile, realm: value.realm, enabled,
    managers: structuredClone(value.managers), invokers: structuredClone(value.invokers),
    policy: structuredClone({
      capabilities, resourceProfileId, loggingEnabled: loggingEnabled ?? true,
      ...(inference !== undefined && { inference }),
      ...(sourceResponseBytes !== undefined && { sourceResponseBytes }),
      ...(inferenceRequestBytes !== undefined && { inferenceRequestBytes }),
      ...(submissionAttemptLimit !== undefined && { submissionAttemptLimit }),
      ...(operationLimit !== undefined && { operationLimit }),
      ...pickDispatcherCapacities(value.policy),
    }),
    source: typeof value.repositoryId === 'string' ? { kind: 'local-build', credentialConfigured: false, approvedWorkflow: null }
      : { kind: 'github-release', repositoryUrl: value.repositoryUrl, repositoryId: value.repositoryId,
      credentialConfigured: Boolean(value.githubPatCiphertext), approvedWorkflow: value.approvedWorkflow && structuredClone(value.approvedWorkflow) },
  };
}

/** Serializable RPC outcomes; never rely on custom Error fields surviving RPC. */
export type OperatorRegistryResult<T> = { ok: true; value: T } | {
  ok: false;
  reason: 'not-found' | 'already-exists' | 'revision-conflict' | 'artifact-unapproved'
    | 'disabled' | 'activity-conflict' | 'authority-expired';
};

/**
 * REQ-OPERATOR-011: Deployment-local registration/admission ordering on SQLite DO
 * storage. Each mutation is one local transaction; no network/discovery or other
 * DO call belongs inside it. The authenticated parent must validate inputs,
 * authorize administration and bind admission intent/deadline to current human
 * authority before RPC. Never expose this binding to child Workers.
 *
 * Receipt creation orders disable/admit, but does not consume a start capability
 * or queue execution in another DO. The activity reconciles by the same ID before
 * its own consume/queue transaction. Readback grants no renewed authority.
 * HTTP authorization and runtime policy enforcement belong to their respective
 * callers; persisted restrictions never replace current human authority.
 */
export class OperatorRegistry extends DurableObject<{ ENCRYPTION_KEY?: string; OPERATOR_ACTIVITY?: Env['OPERATOR_ACTIVITY'] }> {
  /**
   * Parent-authorized rotation. Encrypt outside the transaction, then atomically
   * compare the revision and replace the ciphertext. Only the winner receives
   * plaintext; no retired-key fallback is retained. Losing the response requires
   * an explicit new rotation, not plaintext recovery from a public projection.
   */
  async rotateWebhookKey(
    operatorId: string,
    expectedRevision: number,
  ): Promise<OperatorRegistryResult<{ registration: OperatorRegistrationState; key: string }>> {
    const generated = await createOperatorWebhookKey(operatorId, this.env);
    return this.ctx.storage.transaction<OperatorRegistryResult<{ registration: OperatorRegistrationState; key: string }>>(async tx => {
      const registrationKey = `registration:${operatorId}`;
      const current = await tx.get<OperatorRegistrationState>(registrationKey);
      if (!current) return { ok: false, reason: 'not-found' };
      if (current.revision !== expectedRevision) return { ok: false, reason: 'revision-conflict' };
      const registration = { ...current, revision: current.revision + 1 };
      await tx.put(`webhook-key:${operatorId}`, generated.ciphertext);
      await tx.put(registrationKey, registration);
      return { ok: true, value: { registration, key: generated.key } };
    });
  }

  /** Protected parent-only read for handoff decryption; never a public projection. */
  async getEncryptedWebhookKey(operatorId: string): Promise<string | null> {
    return await this.ctx.storage.get<string>(`webhook-key:${operatorId}`) ?? null;
  }

  /**
   * Authorized endpoint/secret replacement. Validate and encrypt before the local
   * transaction; atomically replace protected configuration and invalidate approval.
   * No discovery/network I/O occurs here. Existing admission receipts are untouched.
   * The authenticated parent owns admin authorization and supplies the record ID.
   */
  async setDistribution(
    operatorId: string, endpoint: string, connectionSecret: string, expectedRevision: number,
  ): Promise<OperatorRegistryResult<OperatorRegistrationState>> {
    const validatedEndpoint = validateOperatorEndpoint(endpoint).href;
    if (!connectionSecret.trim()) throw new ValidationError('Operator connection secret is required');
    const connectionSecretCiphertext = await sealOperatorSecret(connectionSecret, this.env, { purpose: 'connection', recordId: operatorId });
    return this.ctx.storage.transaction<OperatorRegistryResult<OperatorRegistrationState>>(async tx => {
      const key = `registration:${operatorId}`;
      const current = await tx.get<OperatorRegistrationState>(key);
      if (!current) return { ok: false, reason: 'not-found' };
      if (current.revision !== expectedRevision) return { ok: false, reason: 'revision-conflict' };
      const value = { ...current, revision: current.revision + 1, enabled: false, approvedArtifactDigest: null };
      await tx.put(`distribution:${operatorId}`, { endpoint: validatedEndpoint, connectionSecretCiphertext });
      await tx.delete(`approved-manifest:${operatorId}`);
      await tx.delete(`discovered-manifest:${operatorId}`);
      await tx.put(key, value);
      return { ok: true, value };
    });
  }

  /** Parent-only discovery/download input; ciphertext must never enter public projections. */
  async getProtectedDistribution(operatorId: string): Promise<{ endpoint: string; connectionSecretCiphertext: string } | null> {
    return await this.ctx.storage.get<{ endpoint: string; connectionSecretCiphertext: string }>(`distribution:${operatorId}`) ?? null;
  }

  /**
   * Atomically create authenticated discovery, encrypted credentials and restrictive
   * policy, disabled/unapproved. Parent verifies human admin authority and performs
   * discovery before calling. Validation/encryption failures and collisions leave
   * no partial registration; network work never belongs in this transaction.
   */
  async register(
    endpoint: string, connectionSecret: string, manifestJson: string, policyJson: string,
  ): Promise<OperatorRegistryResult<OperatorRegistrationState>> {
    const validatedEndpoint = validateOperatorEndpoint(endpoint).href;
    const manifest = validateManifestJson(manifestJson, validatedEndpoint);
    const policy = normalizePolicyJson(policyJson);
    if (!connectionSecret.trim()) throw new ValidationError('Operator connection secret is required');
    const connectionSecretCiphertext = await sealOperatorSecret(connectionSecret, this.env, { purpose: 'connection', recordId: manifest.id });
    return this.ctx.storage.transaction<OperatorRegistryResult<OperatorRegistrationState>>(async tx => {
      const operatorId = manifest.id;
      const key = `registration:${operatorId}`;
      if (await tx.get(key)) return { ok: false, reason: 'already-exists' };
      const value: OperatorRegistrationState = { operatorId, revision: 1, enabled: false, approvedArtifactDigest: null };
      await tx.put(key, value);
      await tx.put(`distribution:${operatorId}`, { endpoint: validatedEndpoint, connectionSecretCiphertext });
      await tx.put(`discovered-manifest:${operatorId}`, JSON.stringify(manifest));
      await tx.put(`policy:${operatorId}`, policy);
      return { ok: true, value };
    });
  }

  /** Discovered metadata is informative, never artifact approval. */
  async getDiscoveredManifest(operatorId: string): Promise<string | null> {
    return await this.ctx.storage.get<string>(`discovered-manifest:${operatorId}`) ?? null;
  }

  /** Replace validated restrictive policy and disable until explicitly enabled again. */
  async setPolicy(operatorId: string, policyJson: string, expectedRevision: number): Promise<OperatorRegistryResult<OperatorRegistrationState>> {
    const normalized = normalizePolicyJson(policyJson);
    return this.ctx.storage.transaction<OperatorRegistryResult<OperatorRegistrationState>>(async tx => {
      const key = `registration:${operatorId}`;
      const current = await tx.get<OperatorRegistrationState>(key);
      if (!current) return { ok: false, reason: 'not-found' };
      if (current.revision !== expectedRevision) return { ok: false, reason: 'revision-conflict' };
      const value = { ...current, revision: current.revision + 1, enabled: false };
      await tx.put(`policy:${operatorId}`, normalized);
      await tx.put(key, value);
      return { ok: true, value };
    });
  }

  /** Non-secret admin projection; no protected distribution or webhook values. */
  async listRegistrations(): Promise<OperatorRegistrationState[]> {
    const records = await this.ctx.storage.list<OperatorRegistrationState>({ prefix: 'registration:' });
    return [...records.values()].map(({ operatorId, revision, enabled, approvedArtifactDigest }) => ({
      operatorId, revision, enabled, approvedArtifactDigest,
    }));
  }

  /** Non-secret detail projection; never decrypt, contact the publisher or wake owned compute. */
  async getAdminDetail(operatorId: string): Promise<OperatorRegistryResult<OperatorAdminDetail>> {
    return this.ctx.storage.transaction<OperatorRegistryResult<OperatorAdminDetail>>(async tx => {
      const registration = await tx.get<OperatorRegistrationState>(`registration:${operatorId}`);
      if (!registration) return { ok: false, reason: 'not-found' };
      const distribution = await tx.get<{ endpoint: string; connectionSecretCiphertext: string }>(`distribution:${operatorId}`);
      return { ok: true, value: {
        registration: { operatorId: registration.operatorId, revision: registration.revision,
          enabled: registration.enabled, approvedArtifactDigest: registration.approvedArtifactDigest },
        endpoint: distribution?.endpoint ?? null,
        connectionSecretConfigured: !!distribution?.connectionSecretCiphertext,
        webhookKeyConfigured: !!await tx.get(`webhook-key:${operatorId}`),
        discoveredManifestJson: await tx.get<string>(`discovered-manifest:${operatorId}`) ?? null,
        approvedManifestJson: await tx.get<string>(`approved-manifest:${operatorId}`) ?? null,
        policyJson: await tx.get<string>(`policy:${operatorId}`) ?? null,
      } };
    });
  }

  /** Resolve the enabled approved identities needed to prepare a parent-owned activity. */
  async resolveForExecution(operatorId: string): Promise<OperatorRegistryResult<OperatorExecutionSelection>> {
    return this.ctx.storage.transaction<OperatorRegistryResult<OperatorExecutionSelection>>(async tx => {
      const registration = await tx.get<OperatorRegistrationState>(`registration:${operatorId}`);
      if (!registration) return { ok: false, reason: 'not-found' };
      if (!registration.enabled) return { ok: false, reason: 'disabled' };
      if (!registration.approvedArtifactDigest) return { ok: false, reason: 'artifact-unapproved' };
      const manifestJson = await tx.get<string>(`approved-manifest:${operatorId}`);
      const policyJson = await tx.get<string>(`policy:${operatorId}`);
      const distribution = await tx.get<ProtectedDistribution>(`distribution:${operatorId}`);
      if (!manifestJson || !policyJson || !distribution) return { ok: false, reason: 'artifact-unapproved' };
      return { ok: true, value: { operatorId, revision: registration.revision,
        artifactDigest: registration.approvedArtifactDigest, manifestJson, policyJson } };
    });
  }

  /** Parent-only read of the protected distribution pinned by successful admission. */
  async getPinnedDistribution(activityId: string): Promise<ProtectedDistribution | null> {
    return await this.ctx.storage.get<ProtectedDistribution>(`receipt-distribution:${activityId}`) ?? null;
  }

  /** Read only the current restrictive policy, never human authority. */
  async getPolicy(operatorId: string): Promise<string | null> {
    return await this.ctx.storage.get<string>(`policy:${operatorId}`) ?? null;
  }

  /** Create disabled ordering state; duplicate IDs never overwrite it. */
  async create(operatorId: string): Promise<OperatorRegistryResult<OperatorRegistrationState>> {
    return this.ctx.storage.transaction<OperatorRegistryResult<OperatorRegistrationState>>(async tx => {
      const key = `registration:${operatorId}`;
      if (await tx.get(key)) return { ok: false, reason: 'already-exists' };
      const value: OperatorRegistrationState = {
        operatorId, revision: 1, enabled: false, approvedArtifactDigest: null,
      };
      await tx.put(key, value);
      return { ok: true, value };
    });
  }

  /**
   * Parent supplies authenticated, artifact-verified metadata. Revalidate against
   * the current configured origin and stable registration ID within the revision
   * transaction. Store metadata/digest together; approval does not enable. No
   * network I/O or code execution occurs here. Admission copies the approved data.
   */
  async approveManifest(
    operatorId: string, manifestJson: string, expectedRevision: number,
  ): Promise<OperatorRegistryResult<OperatorRegistrationState>> {
    return this.ctx.storage.transaction<OperatorRegistryResult<OperatorRegistrationState>>(async tx => {
      const key = `registration:${operatorId}`;
      const current = await tx.get<OperatorRegistrationState>(key);
      if (!current) return { ok: false, reason: 'not-found' };
      if (current.revision !== expectedRevision) return { ok: false, reason: 'revision-conflict' };
      const distribution = await tx.get<{ endpoint: string }>(`distribution:${operatorId}`);
      if (!distribution) throw new ValidationError('Operator distribution is not configured');
      const approved = validateManifestJson(manifestJson, distribution.endpoint, operatorId);
      const value = { ...current, revision: current.revision + 1, enabled: false, approvedArtifactDigest: approved.artifact.sha256 };
      await tx.put(`approved-manifest:${operatorId}`, JSON.stringify(approved));
      await tx.put(key, value);
      return { ok: true, value };
    });
  }

  /** Read approved metadata only; discovery advertisement alone cannot replace it. */
  async getApprovedManifest(operatorId: string): Promise<string | null> {
    return await this.ctx.storage.get<string>(`approved-manifest:${operatorId}`) ?? null;
  }

  /** Approval always requires a subsequent revision-checked enablement. */
  async approve(operatorId: string, artifactDigest: string, expectedRevision: number): Promise<OperatorRegistryResult<OperatorRegistrationState>> {
    return this.ctx.storage.transaction<OperatorRegistryResult<OperatorRegistrationState>>(async tx => {
      const key = `registration:${operatorId}`;
      const current = await tx.get<OperatorRegistrationState>(key);
      if (!current) return { ok: false, reason: 'not-found' };
      if (current.revision !== expectedRevision) return { ok: false, reason: 'revision-conflict' };
      const value = { ...current, revision: current.revision + 1, enabled: false, approvedArtifactDigest: artifactDigest };
      await tx.delete(`approved-manifest:${operatorId}`);
      await tx.put(key, value);
      return { ok: true, value };
    });
  }

  /** Disable blocks future admission, not existing receipts or their readback. */
  async setEnabled(operatorId: string, enabled: boolean, expectedRevision: number): Promise<OperatorRegistryResult<OperatorRegistrationState>> {
    return this.ctx.storage.transaction<OperatorRegistryResult<OperatorRegistrationState>>(async tx => {
      const key = `registration:${operatorId}`;
      const current = await tx.get<OperatorRegistrationState>(key);
      if (!current) return { ok: false, reason: 'not-found' };
      if (current.revision !== expectedRevision) return { ok: false, reason: 'revision-conflict' };
      if (enabled && !current.approvedArtifactDigest) return { ok: false, reason: 'artifact-unapproved' };
      const value = { ...current, revision: current.revision + 1, enabled };
      await tx.put(key, value);
      return { ok: true, value };
    });
  }

  /** Repeated matching intent reconciles one receipt; it never extends expiry. */
  async admit(request: OperatorAdmissionRequest): Promise<OperatorRegistryResult<OperatorAdmissionReceipt>> {
    return this.ctx.storage.transaction<OperatorRegistryResult<OperatorAdmissionReceipt>>(async tx => {
      const key = `receipt:${request.activityId}`;
      const existing = await tx.get<OperatorAdmissionReceipt>(key);
      if (existing) {
        if (existing.operatorId !== request.operatorId || existing.intentDigest !== request.intentDigest
          || existing.expectedRevision !== request.expectedRevision || existing.deadline !== request.deadline) {
          return { ok: false, reason: 'activity-conflict' };
        }
        if (!Number.isFinite(request.deadline) || request.deadline <= Date.now()) {
          return { ok: false, reason: 'authority-expired' };
        }
        return { ok: true, value: existing };
      }
      const current = await tx.get<OperatorRegistrationState>(`registration:${request.operatorId}`);
      if (!current) return { ok: false, reason: 'not-found' };
      if (current.revision !== request.expectedRevision) return { ok: false, reason: 'revision-conflict' };
      if (!current.enabled) return { ok: false, reason: 'disabled' };
      if (!current.approvedArtifactDigest) return { ok: false, reason: 'artifact-unapproved' };
      const manifestJson = await tx.get<string>(`approved-manifest:${request.operatorId}`);
      const policyJson = await tx.get<string>(`policy:${request.operatorId}`);
      const distribution = await tx.get<ProtectedDistribution>(`distribution:${request.operatorId}`);
      if (manifestJson && (!policyJson || !distribution)) return { ok: false, reason: 'artifact-unapproved' };
      const admittedAt = Date.now();
      if (!Number.isFinite(request.deadline) || request.deadline <= admittedAt) {
        return { ok: false, reason: 'authority-expired' };
      }
      const value: OperatorAdmissionReceipt = {
        ...request, artifactDigest: current.approvedArtifactDigest, admittedAt,
        ...(manifestJson ? { manifestJson } : {}),
        ...(policyJson ? { policyJson } : {}),
      };
      await tx.put(key, value);
      if (distribution) await tx.put(`receipt-distribution:${request.activityId}`, distribution);
      return { ok: true, value };
    });
  }

  /** Read-only reconciliation, including after disablement/expiry; not admission. */
  async getReceipt(activityId: string): Promise<OperatorRegistryResult<OperatorAdmissionReceipt | null>> {
    return { ok: true, value: await this.ctx.storage.get<OperatorAdmissionReceipt>(`receipt:${activityId}`) ?? null };
  }

  /** Additive private tables in the existing SQLite registry, never a user bucket. */
  private managementSchema(): void {
    this.ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS operator_catalog (
      id TEXT PRIMARY KEY, profile TEXT NOT NULL, realm TEXT NOT NULL, enabled INTEGER NOT NULL,
      search TEXT NOT NULL, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS operator_catalog_filters ON operator_catalog(profile, realm, enabled, id);
      CREATE TABLE IF NOT EXISTS operator_acl (principal TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY(principal,id));
      CREATE TABLE IF NOT EXISTS operator_invoker_acl (principal TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY(principal,id));
      CREATE TABLE IF NOT EXISTS operator_search (gram TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY(gram,id));
      CREATE TABLE IF NOT EXISTS operator_search_schema (version INTEGER PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS operator_releases (id TEXT PRIMARY KEY, operator_id TEXT NOT NULL, data TEXT NOT NULL, manifest TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS operator_release_owner ON operator_releases(operator_id,id);
      CREATE TABLE IF NOT EXISTS operator_package_checks (release_id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS operator_agent_requests (bucket TEXT NOT NULL, session_id TEXT NOT NULL,
        data TEXT NOT NULL, PRIMARY KEY(bucket, session_id));
      CREATE INDEX IF NOT EXISTS operator_agent_installation ON operator_agent_requests(json_extract(data, '$.installationId'));
      CREATE TABLE IF NOT EXISTS operator_agent_order (bucket TEXT NOT NULL, session_id TEXT NOT NULL,
        generation INTEGER NOT NULL, submitted INTEGER NOT NULL, PRIMARY KEY(bucket, session_id));
      CREATE TABLE IF NOT EXISTS operator_submissions (id TEXT PRIMARY KEY, operator_id TEXT NOT NULL, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS operator_submissions_source ON operator_submissions(operator_id);
      CREATE INDEX IF NOT EXISTS operator_submission_queue ON operator_submissions(json_extract(data,'$.status'),operator_id);
      CREATE TABLE IF NOT EXISTS operator_automatic_reviews (
        submission_id TEXT NOT NULL, revision INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY(submission_id,revision));
      CREATE TABLE IF NOT EXISTS operator_publications (operator_id TEXT NOT NULL, release_id TEXT NOT NULL,
        data TEXT NOT NULL, PRIMARY KEY(operator_id, release_id));
      CREATE INDEX IF NOT EXISTS publication_order ON operator_publications(release_id);
      CREATE TABLE IF NOT EXISTS operator_publication_search (release_id TEXT PRIMARY KEY, operator_revision INTEGER NOT NULL,
        publication_revision INTEGER NOT NULL, controls_revision INTEGER NOT NULL, terms TEXT);
      CREATE TABLE IF NOT EXISTS operator_installations (id TEXT PRIMARY KEY, operator_id TEXT NOT NULL, name TEXT NOT NULL, enabled INTEGER NOT NULL, data TEXT NOT NULL, UNIQUE(operator_id,name));
      CREATE INDEX IF NOT EXISTS operator_installation_owner ON operator_installations(operator_id,id);
      CREATE INDEX IF NOT EXISTS operator_personal_inventory ON operator_installations(json_extract(data,'$.personalOwnerKey'),operator_id);
      CREATE TABLE IF NOT EXISTS operator_shared_dismissals (viewer_key TEXT NOT NULL, installation_id TEXT NOT NULL,
        PRIMARY KEY(viewer_key, installation_id));
      CREATE TABLE IF NOT EXISTS operator_shared_persistence (installation_id TEXT PRIMARY KEY, persistent INTEGER NOT NULL,
        revision INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS operator_bytes (digest TEXT NOT NULL, part INTEGER NOT NULL, bytes BLOB NOT NULL, PRIMARY KEY(digest,part));
      CREATE TABLE IF NOT EXISTS operator_configuration_history (installation_id TEXT NOT NULL, revision INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY(installation_id,revision));
      CREATE TABLE IF NOT EXISTS operator_admissions (activity_id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS operator_admission_installation ON operator_admissions(json_extract(data, '$.installationId'));
      CREATE TABLE IF NOT EXISTS operator_management_controls (id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS operator_boundary_preparations (
        repository_id INTEGER NOT NULL, pull_request INTEGER NOT NULL, data TEXT NOT NULL,
        PRIMARY KEY(repository_id,pull_request));
      CREATE INDEX IF NOT EXISTS operator_boundary_owner ON operator_boundary_preparations(
        json_extract(data,'$.ownerKey'),repository_id,pull_request);
      CREATE TABLE IF NOT EXISTS operator_boundary_handoffs (
        activity_id TEXT PRIMARY KEY, ciphertext TEXT NOT NULL, expires_at INTEGER NOT NULL,
        consumed INTEGER NOT NULL DEFAULT 0, run_id INTEGER, run_attempt INTEGER);
      CREATE TABLE IF NOT EXISTS operator_boundary_publications (
        repository_id INTEGER NOT NULL, pull_request INTEGER NOT NULL, activity_id TEXT NOT NULL,
        activity_generation INTEGER NOT NULL, effect TEXT NOT NULL, digest TEXT NOT NULL,
        external_id INTEGER, PRIMARY KEY(repository_id,pull_request,activity_id,activity_generation,effect));`);
    const columns = this.ctx.storage.sql.exec<{ name: string }>('PRAGMA table_info(operator_boundary_handoffs)').toArray();
    if (!columns.some(column => column.name === 'run_id')) this.ctx.storage.sql.exec('ALTER TABLE operator_boundary_handoffs ADD COLUMN run_id INTEGER');
    if (!columns.some(column => column.name === 'run_attempt')) this.ctx.storage.sql.exec('ALTER TABLE operator_boundary_handoffs ADD COLUMN run_attempt INTEGER');
    if (!this.ctx.storage.sql.exec('SELECT version FROM operator_search_schema WHERE version=1').toArray().length) {
      for (const row of this.ctx.storage.sql.exec<{ data: string }>('SELECT data FROM operator_catalog').toArray()) {
        this.indexManagementSearch(JSON.parse(row.data) as ManagementOperatorState);
      }
      this.ctx.storage.sql.exec('INSERT INTO operator_search_schema VALUES(1)');
    }
    if (!this.ctx.storage.sql.exec('SELECT version FROM operator_search_schema WHERE version=2').toArray().length) {
      for (const row of this.ctx.storage.sql.exec<{ data: string }>('SELECT data FROM operator_catalog').toArray()) {
        this.indexManagementInvokers(JSON.parse(row.data) as ManagementOperatorState);
      }
      this.ctx.storage.sql.exec('INSERT INTO operator_search_schema VALUES(2)');
    }
    if (!this.ctx.storage.sql.exec('SELECT version FROM operator_search_schema WHERE version=3').toArray().length) {
      for (const row of this.ctx.storage.sql.exec<{ data: string }>(
        `SELECT data FROM operator_catalog WHERE json_type(data,'$.catalogOnly')='true' AND json_type(data,'$.privateOwnerKey') IS NULL`).toArray()) {
        this.indexManagementSearch(JSON.parse(row.data) as ManagementOperatorState);
      }
      this.ctx.storage.sql.exec('INSERT INTO operator_search_schema VALUES(3)');
    }
  }

  private managementControls(): ManagementControls {
    this.managementSchema();
    const row = this.ctx.storage.sql.exec<{ data: string }>('SELECT data FROM operator_management_controls WHERE id=1').toArray()[0];
    return row ? JSON.parse(row.data) : { revision: 0, managers: { users: [], groups: [] }, ceiling: { capabilities: [], resourceProfileIds: [] } };
  }

  /** Only the administrator editor needs the migration draft. Do not copy it into ordinary profiles. */
  async getManagementControls(editor = false): Promise<ManagementControls> {
    const controls = this.managementControls();
    if (!editor || controls.permissions) return controls;
    const nobody: OperatorAudience = { mode: 'nobody', users: [], groups: [] };
    const permissions: OperatorPermissions = { use: nobody, createPrivate: nobody, schedule: nobody, manageShared: nobody };
    if (controls.revision && operatorDeployment(this.env as Env) !== 'onboarding') {
      const use: OperatorAudience = { mode: 'selected', users: [], groups: [] };
      for (const { principal } of this.ctx.storage.sql.exec<{ principal: string }>('SELECT DISTINCT principal FROM operator_invoker_acl ORDER BY principal')) {
        if (principal.startsWith('u:')) use.users.push(principal.slice(2));
        if (principal.startsWith('g:')) {
          const [issuer, id] = JSON.parse(principal.slice(2));
          use.groups.push({ issuer, id });
        }
      }
      if (use.users.length || use.groups.length) permissions.use = use;
      permissions.manageShared = { ...controls.managers, mode: 'selected' };
    }
    return { ...controls, permissions };
  }

  async getBoundaryAction(repositoryId: number, protectedRef: string): Promise<BoundaryActionBinding | null> {
    if (!Number.isSafeInteger(repositoryId) || repositoryId <= 0
      || !/^refs\/heads\/(main|master|develop)$/.test(protectedRef)) return null;
    const controls = this.managementControls();
    const matches = controls.boundaryActions?.filter(value => value.repositoryId === repositoryId
      && value.protectedRef === protectedRef && value.enabled !== false) ?? [];
    return matches.length === 1 ? { ...structuredClone(matches[0]), controlsRevision: controls.revision } : null;
  }

  /** Atomic PR-revision reservation; never returns an Action start credential. */
  async reserveBoundaryPreparation(input: Omit<BoundaryPreparation, 'activityId' | 'phase'> & {
    expectedContextDigest?: string | null;
  }): Promise<OperatorRegistryResult<{ activityId: string; created: boolean }>> {
    if (!Number.isSafeInteger(input.repositoryId) || input.repositoryId <= 0
      || !Number.isSafeInteger(input.pullRequest) || input.pullRequest <= 0
      || !/^refs\/heads\/(main|master|develop)$/.test(input.protectedRef)
      || (input.roundGeneration !== undefined && (!Number.isSafeInteger(input.roundGeneration) || input.roundGeneration < 1))
      || !/^[a-f0-9]{64}$/.test(input.contextDigest) || !/^[a-f0-9]{64}$/.test(input.ownerKey)
      || !/^[A-Za-z0-9_-]{1,128}$/.test(input.installationId)
      || !/^[A-Za-z0-9_-]{1,128}$/.test(input.operatorId)
      || !input.revision || !/^[a-f0-9]{40}$/i.test(input.revision.head)
      || !/^[a-f0-9]{40}$/i.test(input.revision.base)
      || !/^[a-f0-9]{40}$/i.test(input.revision.mergeBase)
      || !Number.isSafeInteger(input.controlsRevision) || input.controlsRevision < 1
      || !Number.isSafeInteger(input.installationRevision) || input.installationRevision < 1
      || !Number.isSafeInteger(input.operatorRevision) || input.operatorRevision < 1
      || !/^[A-Za-z0-9_-]{1,128}$/.test(input.releaseId)
      || !/^[a-f0-9]{64}$/.test(input.bundleDigest)
      || !Number.isSafeInteger(input.workflowId) || input.workflowId < 1
      || !/^[a-f0-9]{64}$/.test(input.workflowDigest)
      || !input.session || !/^[A-Za-z0-9_-]{1,128}$/.test(input.session.bucket)
      || !/^[A-Za-z0-9_-]{1,128}$/.test(input.session.sessionId)
      || !Number.isSafeInteger(input.session.generation) || input.session.generation < 1
      || (input.expectedContextDigest != null && !/^[a-f0-9]{64}$/.test(input.expectedContextDigest))
      || !Number.isSafeInteger(input.deadline) || input.deadline <= Date.now()) {
      throw new ValidationError('Invalid PR boundary reservation');
    }
    this.managementSchema();
    return this.ctx.storage.transactionSync(() => {
      const row = this.ctx.storage.sql.exec<{ data: string }>(
        'SELECT data FROM operator_boundary_preparations WHERE repository_id=? AND pull_request=?',
        input.repositoryId, input.pullRequest).toArray()[0];
      const previous = row ? JSON.parse(row.data) as BoundaryPreparation : null;
      const actions = this.managementControls().boundaryActions?.filter(binding => binding.enabled !== false
        && binding.repositoryId === input.repositoryId
        && binding.protectedRef === input.protectedRef) ?? [];
      const action = actions.length === 1 ? actions[0] : null;
      const selected = this.managementExecution(input.installationId);
      if (!action || this.managementControls().revision !== input.controlsRevision
        || action.installationId !== input.installationId || action.workflowId !== input.workflowId
        || action.workflowDigest !== input.workflowDigest || !selected.ok
        || selected.value.controlsRevision !== input.controlsRevision
        || selected.value.installation.revision !== input.installationRevision
        || selected.value.operator.revision !== input.operatorRevision
        || selected.value.operator.operatorId !== input.operatorId
        || selected.value.release.id !== input.releaseId
        || selected.value.release.bundleDigest !== input.bundleDigest) {
        return { ok: false, reason: 'revision-conflict' };
      }
      const sameRevision = previous && previous.revision?.head === input.revision.head
        && previous.revision?.base === input.revision.base
        && previous.revision?.mergeBase === input.revision.mergeBase;
      if (previous?.contextDigest === input.contextDigest) {
        if (previous.protectedRef !== input.protectedRef || previous.ownerKey !== input.ownerKey
          || previous.session?.bucket !== input.session.bucket
          || previous.session?.sessionId !== input.session.sessionId) {
          return { ok: false, reason: 'activity-conflict' };
        }
        return previous.deadline > Date.now()
          ? { ok: true, value: { activityId: previous.activityId, created: false } }
          : { ok: false, reason: 'authority-expired' };
      }
      if (sameRevision || (previous?.contextDigest ?? null) !== (input.expectedContextDigest ?? null)) {
        return { ok: false, reason: 'revision-conflict' };
      }
      const next: BoundaryPreparation = { repositoryId: input.repositoryId, pullRequest: input.pullRequest,
        contextDigest: input.contextDigest, ownerKey: input.ownerKey, protectedRef: input.protectedRef,
        ...(input.roundGeneration !== undefined ? { roundGeneration: input.roundGeneration } : {}),
        installationId: input.installationId,
        operatorId: input.operatorId, revision: structuredClone(input.revision),
        controlsRevision: input.controlsRevision, installationRevision: input.installationRevision,
        operatorRevision: input.operatorRevision, releaseId: input.releaseId, bundleDigest: input.bundleDigest,
        workflowId: input.workflowId, workflowDigest: input.workflowDigest,
        session: structuredClone(input.session),
        deadline: input.deadline, activityId: crypto.randomUUID(), phase: 'pending' };
      this.ctx.storage.sql.exec('INSERT OR REPLACE INTO operator_boundary_preparations VALUES(?,?,?)',
        input.repositoryId, input.pullRequest, JSON.stringify(next));
      return { ok: true, value: { activityId: next.activityId, created: true } };
    });
  }

  /** Reconciliation is a read only metadata projection; it grants no start authority. */
  async getBoundaryPreparation(repositoryId: number, pullRequest: number): Promise<BoundaryPreparation | null> {
    if (!Number.isSafeInteger(repositoryId) || repositoryId <= 0
      || !Number.isSafeInteger(pullRequest) || pullRequest <= 0) return null;
    this.managementSchema();
    const row = this.ctx.storage.sql.exec<{ data: string }>(
      'SELECT data FROM operator_boundary_preparations WHERE repository_id=? AND pull_request=?',
      repositoryId, pullRequest).toArray()[0];
    return row ? JSON.parse(row.data) as BoundaryPreparation : null;
  }

  private boundarySelectionCurrent(current: BoundaryPreparation): boolean {
    const controls = this.managementControls();
    const actions = controls.boundaryActions?.filter(binding => binding.enabled !== false
      && binding.repositoryId === current.repositoryId
      && binding.protectedRef === current.protectedRef) ?? [];
    const action = actions.length === 1 ? actions[0] : null;
    const selected = this.managementExecution(current.installationId);
    return !!action && selected.ok && controls.revision === current.controlsRevision
      && action.installationId === current.installationId && action.workflowId === current.workflowId
      && action.workflowDigest === current.workflowDigest
      && selected.value.controlsRevision === current.controlsRevision
      && selected.value.installation.revision === current.installationRevision
      && selected.value.operator.revision === current.operatorRevision
      && selected.value.operator.operatorId === current.operatorId
      && selected.value.release.id === current.releaseId
      && selected.value.release.bundleDigest === current.bundleDigest;
  }

  /** Parent-only guard for Activity's final queue transition; no handoff authority leaves this read. */
  async getBoundaryStartGuard(activityId: string): Promise<{ claimed: boolean; repositoryId: number; pullRequest: number;
    head: string; base: string; mergeBase: string; workflowId: number; runId: number; runAttempt: number;
    generation: number; contextDigest: string; workflowSha: string | null;
    session: BoundaryPreparation['session'] } | null> {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(activityId)) return null;
    this.managementSchema();
    const row = this.ctx.storage.sql.exec<{ data: string }>(
      "SELECT data FROM operator_boundary_preparations WHERE json_extract(data,'$.activityId')=? LIMIT 1", activityId).toArray()[0];
    if (!row) return null;
    const current = JSON.parse(row.data) as BoundaryPreparation;
    const action = this.managementControls().boundaryActions?.find(binding => binding.enabled !== false
      && binding.repositoryId === current.repositoryId && binding.protectedRef === current.protectedRef);
    const handoff = this.ctx.storage.sql.exec<{ consumed: number; run_id: number | null; run_attempt: number | null }>(
      'SELECT consumed,run_id,run_attempt FROM operator_boundary_handoffs WHERE activity_id=?', activityId).toArray()[0];
    return { claimed: action?.verified === true && /^[a-f0-9]{40}$/.test(action.runtimeSha ?? '')
      && current.phase === 'claimed' && handoff?.consumed === 1
      && handoff.run_id != null && handoff.run_attempt != null && current.deadline > Date.now()
      && this.boundarySelectionCurrent(current), repositoryId: current.repositoryId, pullRequest: current.pullRequest,
      head: current.revision.head, base: current.revision.base, mergeBase: current.revision.mergeBase,
      workflowId: current.workflowId, runId: handoff?.run_id ?? 0, runAttempt: handoff?.run_attempt ?? 0,
      generation: current.session.generation, contextDigest: current.contextDigest,
      workflowSha: current.claimedWorkflowSha ?? null, session: structuredClone(current.session) };
  }

  /** Terminal publication reconciliation uses immutable claimed identity, not permission to
   * start another drive. Expiry still fences new effects in beginBoundaryPublication. */
  async getBoundaryPublicationGuard(activityId: string): Promise<{
    claimed: boolean; repositoryId: number; pullRequest: number; workflowId: number;
    runId: number; runAttempt: number; contextDigest: string; sessionGeneration: number;
  } | null> {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(activityId)) return null;
    this.managementSchema();
    const row = this.ctx.storage.sql.exec<{ data: string }>(
      "SELECT data FROM operator_boundary_preparations WHERE json_extract(data,'$.activityId')=? LIMIT 1",
      activityId).toArray()[0];
    if (!row) return null;
    const current = JSON.parse(row.data) as BoundaryPreparation;
    const handoff = this.ctx.storage.sql.exec<{ consumed: number; run_id: number | null; run_attempt: number | null }>(
      'SELECT consumed,run_id,run_attempt FROM operator_boundary_handoffs WHERE activity_id=?', activityId).toArray()[0];
    return { claimed: current.phase === 'claimed' && handoff?.consumed === 1
      && handoff.run_id != null && handoff.run_attempt != null && this.boundarySelectionCurrent(current),
    repositoryId: current.repositoryId, pullRequest: current.pullRequest, workflowId: current.workflowId,
    runId: handoff?.run_id ?? 0, runAttempt: handoff?.run_attempt ?? 0,
    contextDigest: current.contextDigest, sessionGeneration: current.session.generation };
  }

  /** OIDC and live session authority are verified by the authenticated parent before this one-time claim. */
  async claimBoundaryPreparation(input: { repositoryId: number; pullRequest: number; head: string; base: string;
    mergeBase: string; workflowId: number; runId: number; runAttempt: number;
    workflowSha?: string }): Promise<OperatorRegistryResult<{
      activityId: string; startCapability: string; repositoryId: number; pullRequest: number;
      head: string; base: string; mergeBase: string; workflowId: number; runId: number;
      runAttempt: number; generation: number; session: BoundaryPreparation['session'] }>> {
    if (!Number.isSafeInteger(input.repositoryId) || input.repositoryId <= 0
      || !Number.isSafeInteger(input.pullRequest) || input.pullRequest <= 0
      || ![input.head, input.base, input.mergeBase].every(sha => /^[a-f0-9]{40}$/i.test(sha))
      || ![input.workflowId, input.runId, input.runAttempt].every(n => Number.isSafeInteger(n) && n > 0)
      || input.workflowSha !== undefined && !/^[a-f0-9]{40}$/.test(input.workflowSha)) {
      throw new ValidationError('Invalid Action claim');
    }
    this.managementSchema();
    const claimed = this.ctx.storage.transactionSync(() => {
      const row = this.ctx.storage.sql.exec<{ data: string }>(
        'SELECT data FROM operator_boundary_preparations WHERE repository_id=? AND pull_request=?',
        input.repositoryId, input.pullRequest).toArray()[0];
      if (!row) return null;
      const current = JSON.parse(row.data) as BoundaryPreparation;
      if (current.phase !== 'prepared' || current.deadline <= Date.now()
        || (current.roundGeneration !== undefined && current.roundGeneration !== 1)
        || current.revision.head !== input.head || current.revision.base !== input.base
        || current.revision.mergeBase !== input.mergeBase || current.workflowId !== input.workflowId
        || !this.boundarySelectionCurrent(current)) return null;
      const handoff = this.ctx.storage.sql.exec<{ ciphertext: string; expires_at: number; consumed: number }>(
        'SELECT ciphertext,expires_at,consumed FROM operator_boundary_handoffs WHERE activity_id=?', current.activityId).toArray()[0];
      if (!handoff || handoff.consumed || handoff.expires_at <= Date.now()) return null;
      this.ctx.storage.sql.exec('UPDATE operator_boundary_handoffs SET consumed=1,run_id=?,run_attempt=? WHERE activity_id=? AND consumed=0',
        input.runId, input.runAttempt, current.activityId);
      this.ctx.storage.sql.exec('UPDATE operator_boundary_preparations SET data=? WHERE repository_id=? AND pull_request=?',
        JSON.stringify({ ...current, phase: 'claimed',
          ...(input.workflowSha ? { claimedWorkflowSha: input.workflowSha } : {}) }),
        input.repositoryId, input.pullRequest);
      return { current, ciphertext: handoff.ciphertext };
    });
    if (!claimed) return { ok: false, reason: 'activity-conflict' };
    const startCapability = await openOperatorSecret(claimed.ciphertext, this.env,
      { purpose: 'handoff', recordId: claimed.current.activityId });
    return { ok: true, value: { activityId: claimed.current.activityId, startCapability,
      ...input, generation: claimed.current.session.generation, session: structuredClone(claimed.current.session) } };
  }

  /** Credential-free, PR-wide journal. The parent verifies OIDC, current GitHub and the terminal
   * Activity drive before calling; this owner never holds a publisher credential or GitHub I/O. */
  private validBoundaryPublication(input: BoundaryPublicationInput): boolean {
    return Number.isSafeInteger(input.repositoryId) && input.repositoryId > 0
      && Number.isSafeInteger(input.pullRequest) && input.pullRequest > 0
      && [input.workflowId, input.runId, input.runAttempt, input.sessionGeneration, input.activityGeneration]
        .every(value => Number.isSafeInteger(value) && value > 0)
      && [input.head, input.base, input.mergeBase].every(value => /^[a-f0-9]{40}$/.test(value))
      && [input.contextDigest, input.digest].every(value => /^[a-f0-9]{64}$/.test(value))
      && /^[A-Za-z0-9_-]{1,128}$/.test(input.activityId)
      && ['artifact', 'comment', 'check'].includes(input.effect);
  }

  private boundaryPublicationCurrent(input: BoundaryPublicationInput): boolean {
    const row = this.ctx.storage.sql.exec<{ data: string }>(
      'SELECT data FROM operator_boundary_preparations WHERE repository_id=? AND pull_request=?',
      input.repositoryId, input.pullRequest).toArray()[0];
    if (!row) return false;
    const current = JSON.parse(row.data) as BoundaryPreparation;
    const handoff = this.ctx.storage.sql.exec<{ consumed: number; run_id: number | null; run_attempt: number | null }>(
      'SELECT consumed,run_id,run_attempt FROM operator_boundary_handoffs WHERE activity_id=?',
      current.activityId).toArray()[0];
    return current.phase === 'claimed' && this.boundarySelectionCurrent(current)
      && current.activityId === input.activityId && current.contextDigest === input.contextDigest
      && current.session.generation === input.sessionGeneration && current.workflowId === input.workflowId
      && current.revision.head === input.head && current.revision.base === input.base
      && current.revision.mergeBase === input.mergeBase && handoff?.consumed === 1
      && handoff.run_id === input.runId && handoff.run_attempt === input.runAttempt;
  }

  private boundaryPublicationRow(input: BoundaryPublicationInput): { digest: string; external_id: number | null } | undefined {
    return this.ctx.storage.sql.exec<{ digest: string; external_id: number | null }>(
      `SELECT digest,external_id FROM operator_boundary_publications
       WHERE repository_id=? AND pull_request=? AND activity_id=? AND activity_generation=? AND effect=?`,
      input.repositoryId, input.pullRequest, input.activityId, input.activityGeneration, input.effect).toArray()[0];
  }

  async beginBoundaryPublication(input: BoundaryPublicationInput): Promise<BoundaryPublicationOutcome> {
    if (!this.validBoundaryPublication(input)) throw new ValidationError('Invalid boundary publication');
    this.managementSchema();
    return this.ctx.storage.transactionSync<BoundaryPublicationOutcome>(() => {
      if (!this.boundaryPublicationCurrent(input)) return { status: 'stale' };
      const existing = this.boundaryPublicationRow(input);
      if (existing) {
        if (existing.digest !== input.digest) return { status: 'conflict' };
        return existing.external_id === null ? { status: 'pending' }
          : { status: 'published', externalId: existing.external_id };
      }
      const reservation = this.ctx.storage.sql.exec<{ deadline: number }>(
        "SELECT json_extract(data,'$.deadline') AS deadline FROM operator_boundary_preparations WHERE repository_id=? AND pull_request=?",
        input.repositoryId, input.pullRequest).toArray()[0];
      if (!reservation || reservation.deadline <= Date.now()) return { status: 'stale' };
      const generation = this.ctx.storage.sql.exec<{ activity_generation: number }>(
        `SELECT activity_generation FROM operator_boundary_publications
         WHERE repository_id=? AND pull_request=? AND activity_id=? LIMIT 1`,
        input.repositoryId, input.pullRequest, input.activityId).toArray()[0];
      if (generation && generation.activity_generation !== input.activityGeneration) return { status: 'stale' };
      this.ctx.storage.sql.exec(`INSERT INTO operator_boundary_publications
        (repository_id,pull_request,activity_id,activity_generation,effect,digest,external_id) VALUES(?,?,?,?,?,?,NULL)`,
      input.repositoryId, input.pullRequest, input.activityId, input.activityGeneration, input.effect, input.digest);
      return { status: 'new' };
    });
  }

  async completeBoundaryPublication(input: BoundaryPublicationInput & { externalId: number }): Promise<BoundaryPublicationOutcome> {
    if (!this.validBoundaryPublication(input) || !Number.isSafeInteger(input.externalId) || input.externalId < 1) {
      throw new ValidationError('Invalid boundary publication receipt');
    }
    this.managementSchema();
    return this.ctx.storage.transactionSync<BoundaryPublicationOutcome>(() => {
      if (!this.boundaryPublicationCurrent(input)) return { status: 'stale' };
      const existing = this.boundaryPublicationRow(input);
      if (!existing) return { status: 'stale' };
      if (existing.digest !== input.digest || existing.external_id !== null && existing.external_id !== input.externalId) {
        return { status: 'conflict' };
      }
      if (existing.external_id === null) this.ctx.storage.sql.exec(
        `UPDATE operator_boundary_publications SET external_id=? WHERE repository_id=? AND pull_request=?
         AND activity_id=? AND activity_generation=? AND effect=? AND digest=? AND external_id IS NULL`,
        input.externalId, input.repositoryId, input.pullRequest, input.activityId,
        input.activityGeneration, input.effect, input.digest);
      return { status: 'published', externalId: input.externalId };
    });
  }

  /** Reconciliation reads immutable metadata only; it is never permission to create again. */
  async getBoundaryPublication(input: BoundaryPublicationInput): Promise<BoundaryPublicationReceipt | null> {
    if (!this.validBoundaryPublication(input)) return null;
    this.managementSchema();
    const row = this.boundaryPublicationRow(input);
    return row && row.digest === input.digest ? row.external_id === null
      ? { status: 'pending', digest: row.digest }
      : { status: 'published', digest: row.digest, externalId: row.external_id } : null;
  }

  async markBoundaryPrepared(repositoryId: number, pullRequest: number, activityId: string,
    contextDigest: string, startCapability: string, startExpiresAt: number): Promise<boolean> {
    if (!/^[A-Za-z0-9_-]{43}$/.test(startCapability) || !Number.isSafeInteger(startExpiresAt)
      || startExpiresAt <= Date.now()) throw new ValidationError('Invalid Action handoff');
    const ciphertext = await sealOperatorSecret(startCapability, this.env,
      { purpose: 'handoff', recordId: activityId });
    this.managementSchema();
    return this.ctx.storage.transactionSync(() => {
      const row = this.ctx.storage.sql.exec<{ data: string }>(
        'SELECT data FROM operator_boundary_preparations WHERE repository_id=? AND pull_request=?',
        repositoryId, pullRequest).toArray()[0];
      const current = row ? JSON.parse(row.data) as BoundaryPreparation : null;
      if (!current || current.activityId !== activityId || current.contextDigest !== contextDigest
        || current.deadline <= Date.now() || startExpiresAt > current.deadline || current.phase !== 'pending') return false;
      const actions = this.managementControls().boundaryActions?.filter(binding => binding.enabled !== false
        && binding.repositoryId === repositoryId
        && binding.protectedRef === current.protectedRef) ?? [];
      const action = actions.length === 1 ? actions[0] : null;
      const selected = this.managementExecution(current.installationId);
      if (!action || !selected.ok || this.managementControls().revision !== current.controlsRevision
        || action.installationId !== current.installationId || action.workflowId !== current.workflowId
        || action.workflowDigest !== current.workflowDigest
        || selected.value.controlsRevision !== current.controlsRevision
        || selected.value.installation.revision !== current.installationRevision
        || selected.value.operator.revision !== current.operatorRevision
        || selected.value.release.id !== current.releaseId
        || selected.value.release.bundleDigest !== current.bundleDigest) return false;
      const existing = this.ctx.storage.sql.exec(
        'SELECT activity_id FROM operator_boundary_handoffs WHERE activity_id=?', activityId).toArray();
      if (existing.length) return false;
      this.ctx.storage.sql.exec(`INSERT INTO operator_boundary_handoffs
        (activity_id,ciphertext,expires_at,consumed) VALUES(?,?,?,0)`,
        activityId, ciphertext, startExpiresAt);
      this.ctx.storage.sql.exec('UPDATE operator_boundary_preparations SET data=? WHERE repository_id=? AND pull_request=?',
        JSON.stringify({ ...current, phase: 'prepared' }), repositoryId, pullRequest);
      return true;
    });
  }

  /** Current human platform-admin authorization belongs to the route, never to submitted ACL data. */
  async setManagementControls(input: ManagementControls, actor: { email: string; expiresAt: number },
    trustedInstallation = false): Promise<OperatorRegistryResult<ManagementControls>> {
    this.managementSchema();
    if (input.localCompilerCommit != null && (!/^[a-f0-9]{40}$/.test(input.localCompilerCommit) || !input.capabilityLimits || !input.permissions)) {
      throw new ValidationError('Private builds require a compiler pin, permissions and private limits');
    }
    if (input.capabilityLimits !== undefined) {
      const limits = capabilityLimitsSchema.safeParse(input.capabilityLimits);
      if (!limits.success || !limitsWithinEnvironment(limits.data, input.ceiling.capabilities)
        || (limits.data.private.r2 || limits.data.curated.r2) && !operatorDeployment(this.env as Env)) {
        throw new ValidationError('Invalid Operator capability limits');
      }
      input = { ...input, capabilityLimits: limits.data };
    }
    if (input.ceiling.sourceResponseBytes !== undefined && (!Number.isInteger(input.ceiling.sourceResponseBytes)
      || input.ceiling.sourceResponseBytes < 1 || input.ceiling.sourceResponseBytes > MAX_SOURCE_RESPONSE_BYTES)) {
      throw new ValidationError('Invalid management source response byte ceiling');
    }
    if (input.boundaryActions !== undefined) {
      const seen = new Set<string>();
      if (!Array.isArray(input.boundaryActions) || input.boundaryActions.length > 100) throw new ValidationError('Invalid boundary Action bindings');
      for (const action of input.boundaryActions) {
        if (!action || !Number.isSafeInteger(action.repositoryId) || action.repositoryId <= 0
          || (action.repository !== undefined && !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(action.repository))
          || seen.has(`${action.repositoryId}:${action.protectedRef}`) || !Number.isSafeInteger(action.workflowId) || action.workflowId <= 0
          || !/^[A-Za-z0-9_-]{1,128}$/.test(action.installationId)
          || !/^\.github\/workflows\/[A-Za-z0-9_.-]+\.ya?ml$/.test(action.workflowPath)
          || !/^refs\/heads\/(main|master|develop)$/.test(action.protectedRef)
          || !/^[a-f0-9]{64}$/i.test(action.workflowDigest)
          || action.enabled === true || (action.verified === true && !trustedInstallation)
          || (action.verified === true && !/^[a-f0-9]{40}$/i.test(action.runtimeSha ?? ''))
          || !Array.isArray(action.events) || action.events.length === 0
          || action.events.some(event => event !== 'pull_request_target' && event !== 'pull_request' && event !== 'push')) {
          throw new ValidationError('Invalid boundary Action binding');
        }
        seen.add(`${action.repositoryId}:${action.protectedRef}`);
      }
    }
    return this.ctx.storage.transactionSync(() => {
      if (!Number.isFinite(actor.expiresAt) || actor.expiresAt <= Date.now()) return { ok: false, reason: 'authority-expired' };
      const current = this.managementControls();
      if (current.revision !== input.revision) return { ok: false, reason: 'revision-conflict' };
      if (current.permissions && !input.permissions || current.capabilityLimits && !input.capabilityLimits
        || current.localCompilerCommit && input.localCompilerCommit === undefined) {
        return { ok: false, reason: 'revision-conflict' };
      }
      if (!trustedInstallation && input.boundaryActions !== undefined && current.boundaryActions?.some(a => a.verified)) {
        return { ok: false, reason: 'revision-conflict' };
      }
      const value = { ...input,
        ...(input.boundaryActions === undefined && current.boundaryActions
          ? { boundaryActions: current.boundaryActions } : {}),
        revision: current.revision + 1 };
      this.ctx.storage.sql.exec('INSERT OR REPLACE INTO operator_management_controls VALUES(1,?)', JSON.stringify(value));
      createLogger('operator-management').info('Operator management controls changed', { actor: actor.email, target: 'management-controls', revision: value.revision });
      return { ok: true, value };
    });
  }

  private withinManagementCeiling(policy: ManagementPolicy, controls = this.managementControls()): boolean {
    const bytes = effectiveSourceResponseBytes(policy);
    return (policy.inference === undefined || inferencePolicySchema.safeParse(policy.inference).success)
      && controls.revision > 0 && policy.capabilities.every(value => controls.ceiling.capabilities.includes(value))
      && (policy.resourceProfileId === null || controls.ceiling.resourceProfileIds.includes(policy.resourceProfileId))
      && Number.isInteger(bytes) && bytes >= 1 && bytes <= MAX_SOURCE_RESPONSE_BYTES
      && bytes <= effectiveSourceResponseBytes(controls.ceiling);
  }

  private managementState(id: string, ownerKey?: string, catalogReleaseId?: string): ManagementOperatorState | null {
    this.managementSchema();
    const row = this.ctx.storage.sql.exec<{ data: string }>('SELECT data FROM operator_catalog WHERE id=?', id).toArray()[0];
    const state = row ? JSON.parse(row.data) as ManagementOperatorState : null;
    if (state && Object.hasOwn(state, 'privateOwnerKey') && (!ownerKey || !/^[a-f0-9]{64}$/.test(ownerKey)
      || state.privateOwnerKey !== ownerKey)) return null;
    if (state?.catalogOnly) {
      const submission = catalogReleaseId && this.submission(catalogReleaseId);
      if (!submission || submission.operatorId !== id || submission.status !== 'approved' || !submission.approval) return null;
      state.policy = submission.approval.policy;
    }
    if (state?.policy.inference !== undefined && !inferencePolicySchema.safeParse(state.policy.inference).success) {
      throw new ValidationError('Invalid operator inference policy');
    }
    return state;
  }

  private indexManagementSearch(state: ManagementOperatorState): void {
    const sql = this.ctx.storage.sql;
    const terms: Array<string | undefined> = [state.repositoryUrl, state.id, state.displayName];
    if (state.catalogOnly) {
      for (const item of sql.exec<{ name: string; description: string; version: string }>(
        `SELECT json_extract(s.data,'$.facts.name') name, json_extract(s.data,'$.facts.description') description,
          json_extract(s.data,'$.facts.version') version ${approvedCopies} AND s.operator_id=?`, state.id)) {
        terms.push(item.name, item.description, item.version);
      }
    } else {
      const facts = this.managementCatalogFacts(state.id);
      if ('name' in facts) terms.push(facts.name, facts.description);
    }
    const search = terms.filter(Boolean).join(' ').toLowerCase();
    sql.exec('UPDATE operator_catalog SET search=? WHERE id=?', search, state.id);
    sql.exec('DELETE FROM operator_search WHERE id=?', state.id);
    const grams = new Set<string>();
    for (let n = 1; n <= 3; n++) for (let i = 0; i <= search.length - n; i++) grams.add(search.slice(i, i + n));
    for (const gram of grams) sql.exec('INSERT INTO operator_search VALUES(?,?)', gram, state.id);
  }

  private indexManagementInvokers(state: ManagementOperatorState): void {
    const sql = this.ctx.storage.sql;
    sql.exec('DELETE FROM operator_invoker_acl WHERE id=?', state.id);
    for (const principal of new Set([...state.invokers.users.map(user => `u:${user.trim().toLowerCase()}`),
      ...state.invokers.groups.map(group => `g:${JSON.stringify([group.issuer, group.id])}`)])) {
      sql.exec('INSERT INTO operator_invoker_acl VALUES(?,?)', principal, state.id);
    }
  }

  private saveManagement(state: ManagementOperatorState, insertOnly = false): ManagementOperatorProjection {
    const sql = this.ctx.storage.sql;
    const enabled = sql.exec(`SELECT id FROM operator_installations WHERE operator_id=? AND ${centralInstallation} AND enabled=1 LIMIT 1`, state.id).toArray().length > 0;
    sql.exec(`${insertOnly ? 'INSERT' : 'INSERT OR REPLACE'} INTO operator_catalog VALUES(?,?,?,?,?,?)`, state.id, state.profile, state.realm, Number(enabled), '', JSON.stringify(state));
    sql.exec('DELETE FROM operator_acl WHERE id=?', state.id);
    for (const principal of new Set([...state.managers.users.map(user => `u:${user.trim().toLowerCase()}`),
      ...state.managers.groups.map(group => `g:${JSON.stringify([group.issuer, group.id])}`)])) {
      sql.exec('INSERT INTO operator_acl VALUES(?,?)', principal, state.id);
    }
    this.indexManagementSearch(state);
    this.indexManagementInvokers(state);
    return managementProjection(state, enabled);
  }

  /** Expiry and operator revision fence grant/source changes across every asynchronous boundary. */
  private managementFence(state: Pick<ManagementOperatorState, 'revision'> | null, authority: ManagementAuthority): OperatorRegistryResult<never> | null {
    if (!state) return { ok: false, reason: 'not-found' };
    if (!Number.isFinite(authority.expiresAt) || authority.expiresAt <= Date.now()) return { ok: false, reason: 'authority-expired' };
    if (state.revision !== authority.operatorRevision || this.managementControls().revision !== authority.controlsRevision) return { ok: false, reason: 'revision-conflict' };
    return null;
  }

  async registerManagement(input: Omit<ManagementAcquisition, 'id' | 'revision' | 'sourceRevision' | 'githubPatCiphertext' | 'privateOwnerKey' | 'catalogOnly' | 'displayName' | 'catalogListing'> & { githubPat: string }, authority: Omit<ManagementAuthority, 'operatorRevision'>): Promise<OperatorRegistryResult<ManagementOperatorProjection>> {
    if (!input.githubPat.trim()) throw new ValidationError('GitHub acquisition credential is required');
    const id = crypto.randomUUID();
    const githubPatCiphertext = await sealOperatorSecret(input.githubPat, this.env, { purpose: 'connection', recordId: id });
    this.managementSchema();
    return this.ctx.storage.transactionSync(() => {
      if (!Number.isFinite(authority.expiresAt) || authority.expiresAt <= Date.now()) return { ok: false, reason: 'authority-expired' };
      if (this.managementControls().revision !== authority.controlsRevision) return { ok: false, reason: 'revision-conflict' };
      if (!this.withinManagementCeiling(input.policy)) throw new ValidationError('Operator exceeds management ceiling');
      if (this.managementState(id)) return { ok: false, reason: 'revision-conflict' };
      const state: ManagementOperatorState = { id, revision: 1, sourceRevision: 1, repositoryUrl: input.repositoryUrl,
        repositoryId: input.repositoryId, githubPatCiphertext, profile: input.profile, realm: input.realm,
        managers: input.managers, invokers: input.invokers, policy: input.policy, approvedWorkflow: input.approvedWorkflow };
      return { ok: true, value: this.saveManagement(state, true) };
    });
  }

  /** Project only an unambiguous pinned version or a sole discovered package description. */
  private managementCatalogFacts(operatorId: string, publicationStatus = false) {
    const installations = this.ctx.storage.sql.exec<{ data: string }>(
      `SELECT data FROM operator_installations WHERE operator_id=? AND ${centralInstallation} LIMIT 100`, operatorId).toArray()
      .map(row => JSON.parse(row.data) as ManagementInstallation);
    const enabled = installations.filter(item => item.enabled);
    const selectedId = enabled.length === 1 ? enabled[0].releaseId : installations.length === 1 ? installations[0].releaseId : null;
    const releases = selectedId
      ? this.ctx.storage.sql.exec<{ data: string; manifest: string }>('SELECT data,manifest FROM operator_releases WHERE id=? AND operator_id=?', selectedId, operatorId).toArray()
      : installations.length === 0
        ? this.ctx.storage.sql.exec<{ data: string; manifest: string }>('SELECT data,manifest FROM operator_releases WHERE operator_id=? LIMIT 2', operatorId).toArray()
        : [];
    if (releases.length !== 1) return { installationCount: installations.length };
    const release = releases[0];
    const manifest = JSON.parse(release.manifest) as { name?: unknown; description?: unknown };
    if (typeof manifest.name !== 'string' || typeof manifest.description !== 'string') throw new ValidationError('Operator description unavailable');
    const version = JSON.parse(release.data) as ManagementRelease;
    const pinned = selectedId ? version : undefined;
    return { name: manifest.name, description: manifest.description, installationCount: installations.length,
      ...(publicationStatus && { approved: version.approved, publication: this.catalogPublication(operatorId, version.id) ?? null }),
      ...(pinned ? { installedGithubReleaseId: pinned.githubReleaseId, installedTagName: pinned.tagName,
        installedPublishedAt: pinned.publishedAt } : {}) };
  }

  /** Permission/search/filter indexes are applied before keyset pagination. No global scan or hidden totals. */
  async listManagementOperators(query: ManagementCatalogQuery) {
    this.managementSchema();
    const principals = [`u:${query.email.trim().toLowerCase()}`, ...query.groups.map(id => `g:${JSON.stringify([query.issuer, id])}`)];
    const params: (string | number)[] = [];
    const administrator = query.platformAdmin && !query.includeInvokers;
    const clauses: string[] = ["json_type(c.data, '$.privateOwnerKey') IS NULL",
      administrator && !query.state ? administratorDefinition : centralDefinition];
    if (query.removed && !administrator) return { items: [], cursor: null };
    if (administrator) {
      clauses.push("coalesce(json_extract(c.data,'$.catalogListing.removed'),0)=?");
      params.push(Number(!!query.removed));
    }
    if (!query.platformAdmin) {
      const selections: string[] = [];
      if (!query.includeInvokers || query.managersEligible) {
        selections.push('SELECT id FROM operator_acl WHERE principal IN (SELECT value FROM json_each(?))');
        params.push(JSON.stringify(principals));
      }
      if (query.includeInvokers) {
        selections.push('SELECT id FROM operator_invoker_acl WHERE principal IN (SELECT value FROM json_each(?))');
        params.push(JSON.stringify(principals));
      }
      clauses.push(`c.id IN (${selections.join(' UNION ')})`);
    }
    clauses.push('c.id>?'); params.push(query.cursor ?? '');
    for (const [column, value] of [['profile', query.profile], ['realm', query.realm]] as const) {
      if (value) { clauses.push(`c.${column}=?`); params.push(value); }
    }
    if (query.state) { clauses.push('c.enabled=?'); params.push(Number(query.state === 'enabled')); }
    if (query.search) {
      clauses.push('c.id IN (SELECT id FROM operator_search WHERE gram=?) AND instr(c.search,?)>0');
      params.push(query.search.slice(0, 3), query.search);
    }
    params.push(query.limit + 1);
    const rows = this.ctx.storage.sql.exec<{ id: string; data: string; enabled: number }>(
      `SELECT c.id,c.data,c.enabled FROM operator_catalog c WHERE ${clauses.join(' AND ')} ORDER BY c.id LIMIT ?`, ...params).toArray();
    const controlsRevision = administrator ? this.managementControls().revision : 0;
    const items = rows.slice(0, query.limit).map(row => {
      const state = JSON.parse(row.data) as ManagementOperatorState;
      const showPublication = administrator && state.profile === 'dispatcher';
      const summary = state.catalogOnly ? this.approvedCatalogSummary(state, this.latestApproval(state.id)!, controlsRevision)
        : { ...managementProjection(state, Boolean(row.enabled)), displayName: state.displayName,
          ...this.managementCatalogFacts(row.id, showPublication) };
      return administrator ? { ...summary, ...this.catalogActions(state, row.enabled, controlsRevision) } : summary;
    });
    return { items, cursor: rows.length > query.limit ? items[items.length - 1].id : null };
  }

  async getManagementOperator(operatorId: string, ownerKey?: string, administrator = false):
    Promise<OperatorRegistryResult<ManagementOperatorProjection & { catalogRemoved?: true }>> {
    const state = this.managementState(operatorId, ownerKey);
    if (!state) return { ok: false, reason: 'not-found' };
    const enabled = this.ctx.storage.sql.exec(`SELECT id FROM operator_installations WHERE operator_id=? AND ${centralInstallation} AND enabled=1 LIMIT 1`, operatorId).toArray().length > 0;
    return { ok: true, value: { ...managementProjection(state, enabled), displayName: state.displayName,
      ...(administrator && state.catalogListing?.removed && { catalogRemoved: true as const }), ...this.managementCatalogFacts(operatorId) } };
  }

  /** Parent-only: the acquisition PAT never enters release, installation or activity records. */
  async getManagementAcquisition(operatorId: string): Promise<OperatorRegistryResult<ManagementAcquisition>> {
    const state = this.managementState(operatorId);
    if (!state || typeof state.repositoryId !== 'number' || !state.approvedWorkflow) return { ok: false, reason: 'not-found' };
    return { ok: true, value: { ...state, repositoryId: state.repositoryId, approvedWorkflow: state.approvedWorkflow } };
  }

  async getManagementReleases(operatorId: string, ownerKey?: string, catalogEligibility = false): Promise<ManagementRelease[]> {
    const state = this.managementState(operatorId, ownerKey);
    if (!state) return [];
    const controls = catalogEligibility && state.profile === 'dispatcher' ? this.managementControls() : null;
    return this.ctx.storage.sql.exec<{ data: string; manifest: string }>('SELECT data,manifest FROM operator_releases WHERE operator_id=? ORDER BY id LIMIT 100', operatorId)
      .toArray().map(row => {
        const manifest = JSON.parse(row.manifest) as { name?: unknown; description?: unknown; application?: OperatorManifest['application'] };
        if (typeof manifest.name !== 'string' || typeof manifest.description !== 'string') throw new ValidationError('Operator description unavailable');
        const release = JSON.parse(row.data) as ManagementRelease;
        return { ...release, name: manifest.name, description: manifest.description,
          ...(controls && { valid: this.publishable(state, release, row.manifest, controls) }),
          ...(manifest.application ? { applicationJson: JSON.stringify(manifest.application) } : {}) };
      });
  }

  async getManagementInstallations(operatorId: string): Promise<(ManagementInstallation & { persistent?: boolean; persistenceRevision?: number })[]> {
    this.managementSchema();
    return this.ctx.storage.sql.exec<{ data: string; persistent: number | null; revision: number | null }>(`
      SELECT i.data, p.persistent, p.revision FROM operator_installations i
      LEFT JOIN operator_shared_persistence p ON p.installation_id=i.id
      WHERE i.operator_id=? AND ${centralInstallation} ORDER BY i.id LIMIT 100`, operatorId).toArray()
      .map(row => ({ ...this.parseManagementInstallation(row.data), ...(row.revision !== null && {
        persistent: row.persistent === 1, persistenceRevision: row.revision }) }));
  }

  /** List policy is independent of the execution revision: a toggle must not disturb an active schedule. */
  async setSharedPersistence(id: string, command: { revision: number; operatorRevision: number; persistenceRevision: number; persistent: boolean },
    actor: { platformAdmin: boolean; human: VerifiedHumanAccessClaims; controlsRevision: number }):
    Promise<OperatorRegistryResult<{ persistent: boolean; persistenceRevision: number }>> {
    const mode = operatorDeployment(this.env as Env);
    if (!mode || !actor.platformAdmin) return { ok: false, reason: 'not-found' };
    this.managementSchema();
    return this.ctx.storage.transactionSync(() => {
      const installation = this.managementInstallation(id);
      const operator = installation && this.managementState(installation.operatorId);
      if (!installation || installation.personalOwnerKey !== undefined || installation.catalog || !operator
        || mode === 'onboarding' && operator.profile !== 'dispatcher') return { ok: false, reason: 'not-found' };
      const fence = this.managementFence(operator, { operatorRevision: command.operatorRevision,
        controlsRevision: actor.controlsRevision, expiresAt: actor.human.expiresAt * 1000 });
      if (fence) return fence;
      const sql = this.ctx.storage.sql;
      const stored = sql.exec<{ revision: number }>('SELECT revision FROM operator_shared_persistence WHERE installation_id=?', id).toArray()[0];
      if ((stored?.revision ?? 0) !== command.persistenceRevision || installation.revision !== command.revision) {
        return { ok: false, reason: 'revision-conflict' };
      }
      const persistenceRevision = command.persistenceRevision + 1;
      sql.exec('INSERT OR REPLACE INTO operator_shared_persistence(installation_id,persistent,revision) VALUES(?,?,?)',
        id, Number(command.persistent), persistenceRevision);
      return { ok: true, value: { persistent: command.persistent, persistenceRevision } };
    });
  }

  /** A shared row is not a personal pin. Removing it never mutates the shared installation or its schedule. */
  async dismissSharedInstallation(id: string, actor: { human: VerifiedHumanAccessClaims; platformAdmin: boolean },
    command: { expectedName: string; confirmed: true; revision: number; controlsRevision: number }): Promise<OperatorRegistryResult<{ id: string }>> {
    const { human, platformAdmin } = actor;
    const viewerKey = await operatorOwnerKey(human);
    this.managementSchema();
    return this.ctx.storage.transactionSync(() => {
      const mode = operatorDeployment(this.env as Env);
      const controls = this.managementControls();
      const rights = operatorRights(human, controls, mode === 'onboarding');
      const installation = this.managementInstallation(id);
      const operator = installation && this.managementState(installation.operatorId);
      if (!mode || !(human.expiresAt * 1000 > Date.now()) || command.confirmed !== true || !installation || !operator
        || installation.personalOwnerKey !== undefined || installation.catalog || (mode === 'onboarding' && operator.profile !== 'dispatcher')
        || !(platformAdmin || rights.sharedUse && canInvokeOperator(human, operator)
          || rights.manageShared && canManageOperator(human, operator, controls.permissions?.manageShared ?? controls.managers))) {
        return { ok: false, reason: 'not-found' };
      }
      if (controls.revision !== command.controlsRevision || installation.revision !== command.revision || installation.name !== command.expectedName) {
        return { ok: false, reason: 'revision-conflict' };
      }
      if (installation.enabled && rights.sharedUse && canInvokeOperator(human, operator)
        && this.ctx.storage.sql.exec('SELECT 1 FROM operator_shared_persistence WHERE installation_id=? AND persistent=1', id).toArray().length) {
        return { ok: false, reason: 'revision-conflict' };
      }
      this.ctx.storage.sql.exec('INSERT OR IGNORE INTO operator_shared_dismissals(viewer_key,installation_id) VALUES(?,?)', viewerKey, id);
      return { ok: true, value: { id } };
    });
  }

  /** REQ-OPERATOR-086 AC2/5: page installation identities after current-human ACL selection. */
  async listManagementInstallationPage(query: Pick<ManagementCatalogQuery,
    'email' | 'issuer' | 'groups' | 'platformAdmin' | 'managersEligible' | 'cursor' | 'profile' | 'useEligible'>
    & { ownerKey?: string; viewerKey?: string }): Promise<{ items: (ManagementInstallation & { testActivityId?: string; persistent?: true })[]; cursor: string | null }> {
    this.managementSchema();
    const params: string[] = [];
    const clauses: string[] = [];
    if (query.profile) {
      clauses.push('i.operator_id IN (SELECT id FROM operator_catalog WHERE profile=?)');
      params.push(query.profile);
    }
    const principals = JSON.stringify([`u:${query.email.trim().toLowerCase()}`,
      ...query.groups.map(id => `g:${JSON.stringify([query.issuer, id])}`)]);
    const invoke = 'i.operator_id IN (SELECT id FROM operator_invoker_acl WHERE principal IN (SELECT value FROM json_each(?)))';
    const visible: string[] = [];
    if (query.platformAdmin) visible.push(centralInstallation);
    else {
      const shared: string[] = [];
      if (query.useEligible !== false) { shared.push(invoke); params.push(principals); }
      if (query.managersEligible) {
        shared.push('i.operator_id IN (SELECT id FROM operator_acl WHERE principal IN (SELECT value FROM json_each(?)))');
        params.push(principals);
      }
      if (shared.length) visible.push(`(${centralInstallation} AND (${shared.join(' OR ')}))`);
    }
    // Management eligibility (even administrator) is never an owner credential.
    if (query.useEligible && query.ownerKey && /^[a-f0-9]{64}$/.test(query.ownerKey)) {
      // Catalog copies use their version audience, never the central installation's invokers.
      const published = `EXISTS (SELECT 1 FROM operator_publications p WHERE p.operator_id=i.operator_id
        AND p.release_id=json_extract(i.data, '$.releaseId') AND ${publicationAudience})`;
      visible.push(`(json_extract(i.data, '$.personalOwnerKey')=? AND (
        (json_type(i.data, '$.catalog') IS NULL AND ${invoke}) OR (json_type(i.data, '$.catalog')='true' AND ${published})))`);
      params.push(query.ownerKey, principals, ...publicationPrincipals(query));
    }
    if (!visible.length) return { items: [], cursor: null };
    clauses.push(`(${visible.join(' OR ')})`, 'i.id>?'); params.push(query.cursor ?? '');
    if (query.viewerKey) {
      // A prior dismissal remains a preference, but an active required assignment takes precedence.
      const required = query.useEligible ? ` OR (p.persistent=1 AND i.enabled=1 AND ${invoke})` : '';
      clauses.push(`(NOT EXISTS (SELECT 1 FROM operator_shared_dismissals d WHERE d.viewer_key=? AND d.installation_id=i.id)${required})`);
      params.push(query.viewerKey);
      if (query.useEligible) params.push(principals);
    }
    const rows = this.ctx.storage.sql.exec<{ data: string; persistent: number | null }>(
      `SELECT i.data, p.persistent FROM operator_installations i LEFT JOIN operator_shared_persistence p ON p.installation_id=i.id
        WHERE ${clauses.join(' AND ')} ORDER BY i.id LIMIT 6`, ...params).toArray();
    const items = rows.slice(0, 5).map(row => {
      const item = this.parseManagementInstallation(row.data);
      if (row.persistent === 1 && item.enabled && !item.personalOwnerKey) return { ...item, persistent: true as const };
      if (!query.ownerKey || item.personalOwnerKey !== query.ownerKey || item.catalog || !item.enabled || !item.releaseId) return item;
      // A reservation is a pointer, not evidence that the test started or passed. Never return the grant.
      const test = this.ctx.storage.sql.exec<{ activityId: string | null }>(`
        SELECT json_extract(a.data, '$.activityId') AS activityId FROM operator_agent_requests a
        JOIN operator_releases r ON r.id=? AND r.operator_id=?
        WHERE json_extract(a.data, '$.installationId')=? AND json_extract(a.data, '$.ownerKey')=?
          AND json_extract(a.data, '$.revision')=? AND json_extract(a.data, '$.controlsRevision')=?
          AND json_extract(a.data, '$.expiresAt')>? AND json_extract(a.data, '$.scope.through')='test'
          AND json_extract(a.data, '$.build')=json_extract(r.data, '$.manifestDigest') || '.' || json_extract(r.data, '$.bundleDigest')
        LIMIT 1`, item.releaseId, item.operatorId, item.id, query.ownerKey, item.revision, this.managementControls().revision, Date.now()).toArray()[0];
      return test?.activityId ? { ...item, testActivityId: test.activityId } : item;
    });
    return { items, cursor: rows.length > 5 ? items[items.length - 1].id : null };
  }

  private managementInstallation(id: string, ownerKey?: string): ManagementInstallation | null {
    this.managementSchema();
    const row = this.ctx.storage.sql.exec<{ data: string }>('SELECT data FROM operator_installations WHERE id=?', id).toArray()[0];
    if (!row) return null;
    const installation = this.parseManagementInstallation(row.data);
    return installationVisibleTo(installation, ownerKey) ? installation : null;
  }

  private parseManagementInstallation(data: string): ManagementInstallation {
    // Publish only the installation contract, never arbitrary persisted fields.
    const { id, operatorId, name, releaseId, revision, enabled, policy, configurationJson, configuration,
      personalOwnerKey, catalog, piReasoningOverride, approvedSourceRevision } = JSON.parse(data) as ManagementInstallation & { configuration?: unknown };
    const parsed: ManagementInstallation = { id, operatorId, name, releaseId, revision, enabled, policy,
      configurationJson, approvedSourceRevision, ...(personalOwnerKey !== undefined && { personalOwnerKey }),
      ...(catalog === true && { catalog }),
      ...(piReasoningOverride !== undefined && { piReasoningOverride }) };
    if (parsed.policy.inference !== undefined && !inferencePolicySchema.safeParse(parsed.policy.inference).success) {
      throw new ValidationError('Invalid installation inference policy');
    }
    if (typeof parsed.configurationJson === 'string') return parsed;
    if (!configuration || typeof configuration !== 'object' || Array.isArray(configuration)) {
      throw new ValidationError('Invalid installation configuration');
    }
    return { ...parsed, configurationJson: JSON.stringify(configuration) };
  }

  private managementConfiguration(input: string): string {
    if (new TextEncoder().encode(input).byteLength > 64 * 1024) throw new ValidationError('Installation configuration exceeds the size limit');
    try {
      const parsed = JSON.parse(input) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
      return JSON.stringify(parsed);
    } catch { throw new ValidationError('Invalid installation configuration'); }
  }

  async getManagementInstallation(installationId: string, ownerKey?: string): Promise<OperatorRegistryResult<ManagementInstallation>> {
    const value = this.managementInstallation(installationId, ownerKey);
    return value ? { ok: true, value } : { ok: false, reason: 'not-found' };
  }

  private saveInstallation(value: ManagementInstallation): void {
    const sql = this.ctx.storage.sql;
    const stored = JSON.stringify(value);
    // Central names are unique per registration. Keep private names out of that namespace,
    // including the uniqueness check, so a collision cannot reveal another owner's copy.
    const nameKey = value.personalOwnerKey ? `private:${value.personalOwnerKey}:${value.id}` : value.name.toLowerCase();
    sql.exec(`INSERT INTO operator_installations VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
      enabled=excluded.enabled, data=excluded.data`, value.id, value.operatorId, nameKey, Number(value.enabled), stored);
    sql.exec('INSERT INTO operator_configuration_history VALUES(?,?,?)', value.id, value.revision, stored);
    if (value.personalOwnerKey !== undefined) return;
    // Losing the last enabled central pin withdraws this version. Re-enable cannot silently republish it.
    if (!value.enabled) sql.exec(`UPDATE operator_publications AS p SET data=json_set(data,
      '$.revision', json_extract(data, '$.revision')+1, '$.audience', json(?))
      WHERE operator_id=? AND json_extract(data, '$.audience.mode')!='nobody' AND NOT EXISTS (
        SELECT 1 FROM operator_installations i WHERE i.operator_id=p.operator_id AND i.enabled=1
          AND json_type(i.data, '$.personalOwnerKey') IS NULL AND json_extract(i.data, '$.releaseId')=p.release_id)`,
      JSON.stringify({ mode: 'nobody', users: [], groups: [] }), value.operatorId);
    sql.exec(`UPDATE operator_catalog SET enabled=EXISTS(SELECT 1 FROM operator_installations WHERE operator_id=? AND ${centralInstallation} AND enabled=1) WHERE id=?`, value.operatorId, value.operatorId);
    const state = sql.exec<{ data: string }>('SELECT data FROM operator_catalog WHERE id=?', value.operatorId).one();
    this.indexManagementSearch(JSON.parse(state.data) as ManagementOperatorState);
  }

  /** Add candidates and pinned bytes atomically; never overwrite an identity or discard rollback artifacts. */
  async replaceManagementReleases(operatorId: string, authority: ManagementAuthority, candidates: ManagementReleaseCandidate[]): Promise<OperatorRegistryResult<ManagementRelease[]>> {
    this.managementSchema();
    return this.ctx.storage.transactionSync(() => {
      const state = this.managementState(operatorId);
      const fence = this.managementFence(state, authority);
      if (fence) return fence;
      const releases: ManagementRelease[] = [];
      for (const candidate of candidates) {
        const release = candidate.release;
        if (release.operatorId !== operatorId || release.repositoryId !== state!.repositoryId || release.sourceRevision !== state!.sourceRevision) {
          throw new ValidationError('Release source changed');
        }
        const previous = this.ctx.storage.sql.exec<{ data: string }>('SELECT data FROM operator_releases WHERE id=?', release.id).toArray()[0];
        if (previous) {
          const old = JSON.parse(previous.data) as ManagementRelease;
          const enriched = { ...old, tagName: old.tagName ?? release.tagName,
            publishedAt: old.publishedAt ?? release.publishedAt };
          const previousIdentity = { ...old, approved: false,
            provenance: { ...old.provenance } };
          const candidateIdentity = { ...release, approved: false,
            provenance: { ...release.provenance } };
          delete previousIdentity.tagName; delete previousIdentity.publishedAt;
          delete candidateIdentity.tagName; delete candidateIdentity.publishedAt;
          // Releases acquired before compiler provenance was mandatory remain
          // immutable and usable. Never invent or persist a compiler identity;
          // only ignore the new field while comparing that exact legacy row.
          if (previousIdentity.provenance.compilerCommit === undefined) {
            delete candidateIdentity.provenance.compilerCommit;
          }
          if ((old.tagName !== undefined && old.tagName !== release.tagName)
            || (old.publishedAt !== undefined && old.publishedAt !== release.publishedAt)
            || JSON.stringify(previousIdentity) !== JSON.stringify(candidateIdentity)) {
            throw new ValidationError('Immutable release identity changed');
          }
          if (old.tagName !== enriched.tagName || old.publishedAt !== enriched.publishedAt) {
            this.ctx.storage.sql.exec('UPDATE operator_releases SET data=? WHERE id=?', JSON.stringify(enriched), release.id);
          }
          releases.push(enriched);
        } else {
          if (this.ctx.storage.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM operator_releases WHERE operator_id=?', operatorId).one().n >= 100) throw new ValidationError('Retained release limit reached');
          this.ctx.storage.sql.exec('INSERT INTO operator_releases VALUES(?,?,?,?)', release.id, operatorId, JSON.stringify(release), candidate.manifestJson);
          releases.push(release);
        }
        this.storeBundle(release.bundleDigest, candidate.bundleBytes);
      }
      this.saveManagement({ ...state!, revision: state!.revision + 1 });
      return { ok: true, value: releases };
    });
  }

  private restrictivePolicy(policy: ManagementPolicy, ceiling: ManagementPolicy): boolean {
    return this.withinManagementCeiling(policy) && policy.capabilities.every(capability => ceiling.capabilities.includes(capability))
      && (policy.resourceProfileId === null || policy.resourceProfileId === ceiling.resourceProfileId)
      && effectiveSourceResponseBytes(policy) <= effectiveSourceResponseBytes(ceiling)
      && (policy.inference?.allowedSources ?? ['managed']).every(source => (ceiling.inference?.allowedSources ?? ['managed']).includes(source))
      && (policy.inference === undefined || ceiling.inference === undefined || (
        policy.inference.routeIds.every(route => ceiling.inference!.routeIds.includes(route))
        && policy.inference.reasoningLevels.every(level => ceiling.inference!.reasoningLevels.includes(level))
        && (!policy.inference.inheritUserDefaults || ceiling.inference.inheritUserDefaults)
      ));
  }

  async createManagementInstallation(operatorId: string, name: string, policy: ManagementPolicy, authority: ManagementAuthority, configurationJson = '{}', piReasoningOverride?: PiReasoningLevel): Promise<OperatorRegistryResult<ManagementInstallation>> {
    this.managementSchema();
    return this.ctx.storage.transactionSync(() => {
      const state = this.managementState(operatorId);
      const fence = this.managementFence(state, authority);
      if (fence) return fence;
      if (!this.restrictivePolicy(policy, state!.policy)) throw new ValidationError('Installation exceeds operator policy');
      if (this.ctx.storage.sql.exec('SELECT id FROM operator_installations WHERE operator_id=? AND name=?', operatorId, name.toLowerCase()).toArray().length) return { ok: false, reason: 'already-exists' };
      if (this.ctx.storage.sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM operator_installations WHERE operator_id=? AND ${centralInstallation}`, operatorId).one().n >= 100) throw new ValidationError('Installation limit reached');
      if (piReasoningOverride !== undefined && (state!.profile === 'dispatcher' || !isPiReasoningLevel(piReasoningOverride))) throw new ValidationError('Invalid Pi reasoning override');
      const value: ManagementInstallation = { id: crypto.randomUUID(), operatorId, name, releaseId: null, revision: 1,
        ...(piReasoningOverride !== undefined && { piReasoningOverride }),
        enabled: false, policy, configurationJson: this.managementConfiguration(configurationJson), approvedSourceRevision: null };
      this.saveInstallation(value);
      return { ok: true, value };
    });
  }

  private storeBundle(digest: string, bytes: Uint8Array): void {
    // Keep each chunk below the Durable Object per-value limit and retain original pins.
    for (let offset = 0, part = 0; offset < bytes.length; offset += 64 * 1024, part++) {
      this.ctx.storage.sql.exec('INSERT OR IGNORE INTO operator_bytes VALUES(?,?,?)', digest, part, bytes.slice(offset, offset + 64 * 1024));
    }
  }

  private bundleMatches(digest: string): boolean {
    const bytes = this.storedBundle(digest);
    return !!bytes && packageHash(bytes) === digest;
  }

  private submission(id: string): SubmissionRecord | undefined {
    const row = this.ctx.storage.sql.exec<{ data: string }>('SELECT data FROM operator_submissions WHERE id=?', id).toArray()[0];
    return row && JSON.parse(row.data) as SubmissionRecord;
  }

  private creatorPackage(id: string, human: VerifiedHumanAccessClaims, ownerKey: string) {
    const mode = operatorDeployment(this.env as Env);
    const controls = this.managementControls();
    const rights = operatorRights(human, controls, mode === 'onboarding');
    if (!mode || !rights.use || !rights.createPrivate || !controls.capabilityLimits || human.expiresAt * 1000 <= Date.now()) return null;
    const selected = this.managementSelection(id, ownerKey);
    if (!selected.ok) return null;
    const { operator, installation, release, manifestJson } = selected.value;
    const state = this.managementState(operator.id, ownerKey);
    if (!state || installation.catalog || installation.personalOwnerKey !== ownerKey || state.privateOwnerKey !== ownerKey
      || release.operatorId !== state.id || release.id !== installation.releaseId || !canInvokeOperator(human, operator)) return null;
    const fingerprint = packageFingerprint(state, release, manifestJson);
    if (!this.ctx.storage.sql.exec('SELECT 1 FROM operator_package_checks WHERE release_id=? AND fingerprint=?', release.id, fingerprint).toArray().length) return null;
    const submissionId = `submission-${packageHash(release.id)}`;
    const previous = this.submission(submissionId);
    const manifest = parsePinnedOperatorManifest(manifestJson, state.repositoryUrl);
    if (sourceRestriction(controls.capabilityLimits.private, release.requestedCapabilities, !!manifest.application?.githubWriteRepositoriesPath)) return null;
    const facts = submittedPackage(state, release, manifestJson, controls, previous?.facts.description ?? manifest.description);
    return { facts, previous, fingerprint, submissionId, source: packageSource(state), release, controls, installation, manifestId: manifest.id, manifestName: manifest.name };
  }

  /** A creator follows the latest review for this pin. Agent repair still sees only the installed package. */
  private creatorSubmission(id: string, human: VerifiedHumanAccessClaims, ownerKey: string) {
    const base = this.creatorPackage(id, human, ownerKey);
    if (!base?.previous || typeof base.source.repositoryId !== 'number') return base;
    const row = this.ctx.storage.sql.exec<{ data: string }>(`SELECT data FROM operator_submissions
      WHERE operator_id=? AND json_extract(data,'$.baseReleaseId')=? ORDER BY rowid DESC LIMIT 1`,
      base.previous.operatorId, base.release.id).toArray()[0];
    if (!row) return base;
    const previous = JSON.parse(row.data) as SubmissionRecord;
    const stored = this.storedSubmission(previous);
    if (!stored || previous.originalId !== base.release.operatorId || !sameApplicationValue(previous.source, base.source)) return null;
    const { release, manifest } = stored;
    const parsed = parsePinnedOperatorManifest(manifest, base.source.repositoryUrl);
    if (parsed.id !== base.manifestId || !base.controls.capabilityLimits) return null;
    // Limits can invalidate this proposal without revoking access to its feedback or the installed source.
    const restricted = sourceRestriction(base.controls.capabilityLimits.private, release.requestedCapabilities, !!parsed.application?.githubWriteRepositoriesPath);
    const facts = restricted ? null : submittedPackage(base.source, release, manifest, base.controls, previous.facts.description);
    return { ...base, previous, release, facts, fingerprint: previous.fingerprint, submissionId: previous.id };
  }

  async privateSubmission(id: string, human: VerifiedHumanAccessClaims) {
    const candidate = this.creatorSubmission(id, human, await operatorOwnerKey(human));
    if (!candidate) return null;
    const { previous, release, controls, installation } = candidate;
    const facts = candidate.facts ?? previous?.facts;
    if (!facts) return null;
    const publication = previous && this.catalogPublication(previous.operatorId, previous.id);
    return { ...facts, githubProposal: previous?.baseReleaseId ? previous.source : null,
      releaseId: release.id, revision: installation.revision, controlsRevision: controls.revision,
      submissionRevision: previous?.revision ?? 0, status: previous?.status ?? 'draft', feedback: previous?.feedback,
      published: !!publication && publication.audience.mode !== 'nobody', valid: !!candidate.facts };
  }

  async submitPrivateRelease(command: SubmissionCommand, human: VerifiedHumanAccessClaims,
    connectedProposalId?: string): Promise<OperatorRegistryResult<{ revision: number }>> {
    const ownerKey = await operatorOwnerKey(human);
    return this.ctx.storage.transactionSync(() => {
      const candidate = this.creatorSubmission(command.installationId, human, ownerKey);
      if (!candidate) return { ok: false, reason: 'not-found' };
      const { installation, release, controls, fingerprint, previous, submissionId, source } = candidate;
      if ((previous?.revision ?? 0) !== command.submissionRevision || previous && previous.status !== 'changes'
        || previous?.baseReleaseId && connectedProposalId !== release.id
        || controls.revision !== command.controlsRevision || installation.revision !== command.revision
        || release.id !== command.releaseId || release.bundleDigest !== command.bundleDigest || release.manifestDigest !== command.manifestDigest) {
        return { ok: false, reason: 'revision-conflict' };
      }
      if (!candidate.facts || !this.bundleMatches(release.bundleDigest)) return { ok: false, reason: 'artifact-unapproved' };
      const facts = { ...candidate.facts, description: command.description };
      const operatorId = `curated-${packageHash(release.operatorId)}`;
      if (release.githubReleaseId && this.conflictingCatalogReview(operatorId, release, true)) {
        return { ok: false, reason: 'revision-conflict' };
      }
      const sql = this.ctx.storage.sql;
      const prior = sql.exec<{ data: string }>('SELECT data FROM operator_submissions WHERE operator_id=? ORDER BY rowid DESC LIMIT 1', operatorId).toArray()[0];
      const baseline = previous ?? (prior && JSON.parse(prior.data) as SubmissionRecord);
      const record: SubmissionRecord = { id: submissionId, operatorId, originalId: release.operatorId, originalReleaseId: release.id,
        baseReleaseId: previous?.baseReleaseId, revision: command.submissionRevision + 1, status: 'pending', source, fingerprint, facts,
        changes: submissionChanges(baseline?.facts, facts) };
      sql.exec('INSERT OR REPLACE INTO operator_submissions VALUES(?,?,?)', record.id, operatorId, JSON.stringify(record));
      return { ok: true, value: { revision: record.revision } };
    });
  }

  /** Preview is read-only. Confirmation receives a fresh acquisition and fences the entire displayed build. */
  async githubSubmission(command: GithubSubmissionCommand, human: VerifiedHumanAccessClaims, github: PrivateGithubPackage)
    : Promise<OperatorRegistryResult<{ candidate: (SubmissionFacts & { fingerprint: string }) | null } | { revision: number }>> {
    const ownerKey = await operatorOwnerKey(human);
    return this.ctx.storage.transactionSync(() => {
      const current = this.creatorSubmission(command.installationId, human, ownerKey);
      if (!current?.previous || typeof current.source.repositoryId !== 'number') return { ok: false, reason: 'not-found' };
      const { source, controls, previous, installation, release: prior } = current;
      if (!installation.releaseId || previous.status === 'pending' || command.submissionRevision !== previous.revision || command.releaseId !== prior.id
        || command.revision !== installation.revision || command.controlsRevision !== controls.revision) return { ok: false, reason: 'revision-conflict' };
      const { manifestJson, bundleBytes } = github;
      const manifest = parsePinnedOperatorManifest(manifestJson, source.repositoryUrl);
      if (github.repositoryUrl !== source.repositoryUrl || github.release.repositoryId !== source.repositoryId
        || !sameApplicationValue(github.approvedWorkflow, source.approvedWorkflow) || manifest.id !== current.manifestId
        || !controls.capabilityLimits || sourceRestriction(controls.capabilityLimits.private, manifest.requiredCapabilities,
          !!manifest.application?.githubWriteRepositoriesPath) || packageHash(bundleBytes) !== github.release.bundleDigest) {
        return { ok: false, reason: 'artifact-unapproved' };
      }
      // Acquisition IDs are ephemeral. Normalize them before comparing the two independent reads.
      const release: ManagementRelease = { ...github.release, operatorId: prior.operatorId, approved: true,
        id: `proposal-${packageHash(JSON.stringify([prior.operatorId, source.repositoryId, github.release.assets]))}` };
      const facts = submittedPackage(source, release, manifestJson, controls,
        command.action === 'submit' ? command.description : manifest.description);
      if (!facts || !release.githubReleaseId || !release.tagName || !release.publishedAt || !prior.publishedAt) {
        return { ok: false, reason: 'artifact-unapproved' };
      }
      if (command.action === 'check' && packageFingerprint(source, { ...release, id: prior.id }, manifestJson) === current.fingerprint) {
        return { ok: true, value: { candidate: null } };
      }
      const sql = this.ctx.storage.sql;
      if (!(Date.parse(release.publishedAt) > Date.parse(prior.publishedAt))
        || this.conflictingCatalogReview(previous.operatorId, release, true) || sql.exec(`SELECT 1 FROM operator_releases
        WHERE operator_id=? AND (id=? OR json_extract(data,'$.githubReleaseId')=? OR json_extract(data,'$.tagName')=?
          OR json_extract(data,'$.sourceCommit')=? OR json_extract(data,'$.bundleDigest')=?) LIMIT 1`, prior.operatorId,
        release.id, release.githubReleaseId, release.tagName, release.sourceCommit, release.bundleDigest).toArray().length) {
        return { ok: false, reason: 'revision-conflict' };
      }
      const fingerprint = packageFingerprint(source, release, manifestJson);
      if (command.action === 'check') return { ok: true, value: { candidate: { ...facts, fingerprint } } };
      if (command.fingerprint !== fingerprint) return { ok: false, reason: 'revision-conflict' };
      const record: SubmissionRecord = { id: `submission-${packageHash(release.id)}`, operatorId: previous.operatorId,
        originalId: prior.operatorId, originalReleaseId: release.id, baseReleaseId: installation.releaseId,
        revision: 1, status: 'pending', source, fingerprint, facts, changes: submissionChanges(previous.facts, facts) };
      sql.exec('INSERT INTO operator_releases VALUES(?,?,?,?)', release.id, prior.operatorId, JSON.stringify(release), manifestJson);
      this.storeBundle(release.bundleDigest, bundleBytes);
      if (!this.bundleMatches(release.bundleDigest)) throw new ValidationError('Stored package mismatch');
      sql.exec('INSERT INTO operator_submissions VALUES(?,?,?)', record.id, record.operatorId, JSON.stringify(record));
      return { ok: true, value: { revision: record.revision } };
    });
  }

  /** Re-open the immutable package, not the author's installation, credentials or latest build. */
  private storedSubmission(record: SubmissionRecord) {
    const row = this.ctx.storage.sql.exec<{ data: string; manifest: string }>(
      'SELECT data,manifest FROM operator_releases WHERE id=? AND operator_id=?', record.originalReleaseId, record.originalId).toArray()[0];
    if (!row) return null;
    const release = JSON.parse(row.data) as ManagementRelease;
    if (record.fingerprint !== packageFingerprint(record.source, release, row.manifest)) return null;
    return { release, manifest: row.manifest };
  }

  private reviewPackage(record: SubmissionRecord, controls: ManagementControls) {
    const stored = this.storedSubmission(record);
    if (!stored) return null;
    const facts = submittedPackage(record.source, stored.release, stored.manifest, controls, record.facts.description);
    return facts && sameApplicationValue(facts, record.facts) ? stored : null;
  }

  /** The human queue pages Operators, not versions. Validate package bytes only when the
   * administrator opens a specific review. The flat five-review agent contract stays separate. */
  async submissionQueue(actor: SubmissionActor, cursor: string | null, view:
    { view: 'operators'; filter: 'pending' | 'approved' | 'all'; query: string }
    | { view: 'history'; operatorId: string; exclude: string }) {
    if (!operatorDeployment(this.env as Env) || !actor.platformAdmin || !(actor.human.expiresAt * 1000 > Date.now())) return null;
    this.managementSchema();
    const sql = this.ctx.storage.sql;
    const summary = (data: string) => {
      const item = JSON.parse(data) as SubmissionRecord;
      const { name, version, source, description } = item.facts;
      const audience = this.catalogPublication(item.operatorId, item.id)?.audience;
      return { id: item.id, operatorId: item.operatorId, name, version, source, description,
        status: item.status, published: !!audience && audience.mode !== 'nobody', update: !!(item.baseReleaseId || item.catalogUpdate) };
    };
    if (view.view === 'history') {
      const rows = sql.exec<{ data: string }>(`SELECT data FROM operator_submissions
        WHERE operator_id=? AND id<>? AND id>? ORDER BY id LIMIT 6`, view.operatorId, view.exclude, cursor ?? '').toArray();
      const items = rows.slice(0, 5).map(row => summary(row.data));
      return { items, cursor: rows.length > 5 ? items[4].id : null };
    }
    // Use arrival order only for which version to highlight, never as release precedence.
    // Count and page the same matching IDs even when an older version matched the search.
    const groups = `WITH grouped AS (SELECT operator_id, count(*) versions, max(rowid) newest,
        max(CASE WHEN json_extract(data,'$.status')='pending' THEN rowid END) pending,
        max(CASE WHEN json_extract(data,'$.status')='approved' THEN rowid END) approved
      FROM operator_submissions GROUP BY operator_id
      HAVING ?='' OR max(instr(lower(json_extract(data,'$.facts.name')), lower(?)))>0)`;
    const totals = sql.exec<{ all: number; pending: number; approved: number }>(`${groups}
      SELECT count(*) AS "all", count(pending) pending, count(approved) approved FROM grouped`, view.query, view.query).one();
    const head = view.filter === 'pending' ? 'g.pending' : view.filter === 'approved' ? 'g.approved' : 'coalesce(g.pending,g.newest)';
    const rows = sql.exec<{ data: string; versions: number; live: string | null }>(`${groups}
      SELECT s.data, g.versions, (SELECT json_extract(v.data,'$.facts.version') FROM operator_submissions v
        JOIN operator_publications p ON p.operator_id=v.operator_id AND p.release_id=v.id
        WHERE v.operator_id=g.operator_id AND json_extract(p.data,'$.audience.mode')!='nobody'
        ORDER BY v.rowid DESC LIMIT 1) live FROM grouped g JOIN operator_submissions s ON s.rowid=${head}
      WHERE g.operator_id>? ORDER BY g.operator_id LIMIT 6`, view.query, view.query, cursor ?? '').toArray();
    const items = rows.slice(0, 5).map(row => ({ ...summary(row.data), versions: row.versions, live: row.live }));
    return { items, totals, cursor: rows.length > 5 ? items[4].operatorId : null };
  }

  async listSubmissions(cursor: string | null, actor: SubmissionActor, exact?: { operatorId: string; id: string }) {
    if (!operatorDeployment(this.env as Env) || !actor.platformAdmin || !(actor.human.expiresAt * 1000 > Date.now())) return null;
    const controls = this.managementControls();
    const rows = exact ? this.ctx.storage.sql.exec<{ data: string }>(
      'SELECT data FROM operator_submissions WHERE operator_id=? AND id=?', exact.operatorId, exact.id).toArray()
      : this.ctx.storage.sql.exec<{ data: string }>(
        'SELECT data FROM operator_submissions WHERE id>? ORDER BY id LIMIT 6', cursor ?? '').toArray();
    if (exact && !rows.length) return null;
    const items = rows.slice(0, 5).map(row => {
      const record = JSON.parse(row.data) as SubmissionRecord;
      const { id, status, operatorId, revision, facts, changes, feedback } = record;
      const publication = this.catalogPublication(operatorId, id) ?? null;
      const listing = this.managementState(operatorId, undefined, id);
      const trace = this.ctx.storage.sql.exec<{ data: string }>(`SELECT data FROM operator_automatic_reviews
        WHERE submission_id=? AND revision>=? ORDER BY revision DESC LIMIT 1`, id, status === 'pending' ? revision : revision - 1).toArray()[0];
      return { ...facts, id, revision, status, changes, feedback, ...(record.catalogUpdate && { catalogUpdate: true as const }),
        ...(trace && { automaticReview: (JSON.parse(trace.data) as { review: AutomaticReview }).review }),
        operatorId, operatorRevision: listing?.revision ?? 1,
        ...(listing?.catalogListing?.removed && { catalogRemoved: true as const }),
        valid: !!this.reviewPackage(record, controls) && this.bundleMatches(facts.bundleDigest), controlsRevision: controls.revision, publication };
    });
    return { items, cursor: rows.length > 5 ? items[items.length - 1].id : null };
  }

  async reviewSubmission(command: ReviewCommand, actor: SubmissionActor, routes: string[] = []): Promise<OperatorRegistryResult<{ revision: number }>> {
    const mode = operatorDeployment(this.env as Env);
    if (!mode || !actor.platformAdmin || actor.human.expiresAt * 1000 <= Date.now()) return { ok: false, reason: 'not-found' };
    this.managementSchema();
    return this.ctx.storage.transactionSync(() => this.#decideSubmission(command, mode, routes));
  }

  /** The caller must establish its own authority inside the same transaction. A flag
   * advances the review revision but leaves the human decision open. */
  #decideSubmission(command: ReviewCommand | (Omit<ReviewCommand, 'decision'> & { decision: 'flag' }),
    mode: 'enterprise' | 'onboarding', routes: string[]): OperatorRegistryResult<{ revision: number }> {
    const record = this.submission(command.id);
    if (!record) return { ok: false, reason: 'not-found' };
    const controls = this.managementControls();
    if (record.status !== 'pending' || command.revision !== record.revision || controls.revision !== command.controlsRevision
      || command.bundleDigest !== record.facts.bundleDigest || command.manifestDigest !== record.facts.manifestDigest) {
      return { ok: false, reason: 'revision-conflict' };
    }
    const sql = this.ctx.storage.sql;
    if (command.decision === 'changes') {
      record.feedback = command.feedback;
      record.status = 'changes';
    } else if (command.decision === 'approve') {
      const candidate = this.reviewPackage(record, controls);
      if (!candidate || !this.bundleMatches(candidate.release.bundleDigest)) return { ok: false, reason: 'artifact-unapproved' };
      const { operatorId, source } = record;
      const repositoryId: OperatorSourceId = typeof source.repositoryId === 'number' ? source.repositoryId : `local-${packageHash(operatorId)}`;
      const policy = this.packagePolicy(candidate.release.requestedCapabilities, controls, mode, routes);
      if (!this.withinManagementCeiling(policy, controls)) return { ok: false, reason: 'artifact-unapproved' };
      const definition: ManagementOperatorState = { ...source, id: operatorId, catalogOnly: true, revision: 1, repositoryId,
        profile: 'dispatcher', realm: 'internal', githubPatCiphertext: '', managers: { users: [], groups: [] }, invokers: { users: [], groups: [] }, policy };
      const existing = sql.exec<{ data: string }>('SELECT data FROM operator_catalog WHERE id=?', operatorId).toArray()[0];
      if (existing) {
        const state = JSON.parse(existing.data) as ManagementOperatorState;
        if (!state.catalogOnly || !sameApplicationValue(packageSource(state), packageSource(definition))) return { ok: false, reason: 'revision-conflict' };
      } else {
        sql.exec('INSERT INTO operator_catalog VALUES(?,?,?,?,?,?)', operatorId, 'dispatcher', 'internal', 1, '', JSON.stringify(definition));
      }
      const release: ManagementRelease = { ...candidate.release, id: record.id, operatorId, repositoryId };
      sql.exec('INSERT INTO operator_releases VALUES(?,?,?,?)', record.id, operatorId, JSON.stringify(release), candidate.manifest);
      record.approval = { policy, fingerprint: packageFingerprint(definition, release, candidate.manifest) };
      record.status = 'approved';
    }
    record.revision++;
    sql.exec('UPDATE operator_submissions SET data=? WHERE id=?', JSON.stringify(record), record.id);
    if (record.status === 'approved') this.indexManagementSearch(this.managementState(record.operatorId, undefined, record.id)!);
    return { ok: true, value: { revision: record.revision } };
  }

  /** Apply the same exclusions before pagination and when a child names an exact target.
   * Never project private ownership, credentials, configuration, feedback or other runs. */
  private reviewCandidates(binding: RuntimeApplicationStateBinding, applicationId: string, request: CatalogReviewRequest) {
    const deciding = request.operation === 'decide';
    const rows = this.ctx.storage.sql.exec<{ data: string }>(`SELECT s.data FROM operator_submissions s
      JOIN operator_releases r ON r.id=json_extract(s.data,'$.originalReleaseId') AND r.operator_id=json_extract(s.data,'$.originalId')
      JOIN operator_catalog c ON c.id=r.operator_id
      WHERE s.id ${deciding ? '=' : '>'} ? AND json_extract(s.data,'$.status')='pending'
        AND json_extract(c.data,'$.privateOwnerKey')<>? AND s.operator_id<>? AND r.operator_id<>?
        AND json_extract(r.data,'$.repositoryId')<>? AND json_extract(r.data,'$.bundleDigest')<>?
        AND json_extract(r.manifest,'$.id')<>?
        AND NOT EXISTS (SELECT 1 FROM json_each(r.manifest,'$.requiredCapabilities') WHERE value='catalog-review')
        AND NOT EXISTS (SELECT 1 FROM operator_automatic_reviews a WHERE a.submission_id=s.id AND a.revision=json_extract(s.data,'$.revision'))
      ORDER BY s.id LIMIT 6`, deciding ? request.pin.id : request.cursor ?? '', binding.ownerKey,
      binding.operatorId, binding.operatorId, binding.sourceRepositoryId, binding.bundleDigest, applicationId).toArray();
    const controls = this.managementControls();
    const items = rows.slice(0, 5).map(row => {
      const record = JSON.parse(row.data) as SubmissionRecord;
      const { id, revision, facts, operatorId } = record;
      const { bundleDigest, manifestDigest } = facts;
      const latest = this.latestApproval(operatorId);
      const candidate = this.reviewPackage(record, controls);
      const valid = !!candidate && this.bundleMatches(bundleDigest) && (!latest || (
        latest.record.facts.bundleDigest !== bundleDigest && (!candidate.release.githubReleaseId ||
          !!latest.publishedAt && !!candidate.release.publishedAt && Date.parse(candidate.release.publishedAt) > Date.parse(latest.publishedAt))));
      const changes = submissionChanges(latest?.record.facts, facts);
      const fingerprint = packageHash(JSON.stringify([binding.activityId, id, revision, controls.revision, record.fingerprint,
        facts, latest?.record.approval?.fingerprint, changes, valid]));
      return { ...facts, changes, valid, pin: { id, revision, controlsRevision: controls.revision, bundleDigest, manifestDigest, fingerprint } };
    });
    return { items, cursor: rows.length > 5 ? items[items.length - 1].pin.id : null };
  }

  /** REQ-OPERATOR-247: only Activity supplies this server-side binding. No administrator
   * identity or human review RPC is used. Reopen current local grants after all I/O. */
  async applyCatalogReview(binding: RuntimeApplicationStateBinding, input: CatalogReviewRequest, routes: string[]) {
    const mode = operatorDeployment(this.env as Env);
    const parsed = catalogReviewRequest.safeParse(input);
    if (!mode || !parsed.success || !binding.delegation?.catalogReview || !/^timer-[a-f0-9]{64}$/.test(binding.activityId)
      || binding.ownerKey !== await operatorOwnerKey(binding.human) || !this.applicationStateCurrent(binding)
      || !await activePersonalAccount(this.env as Env, binding.human.email)) return { status: 'denied' } as const;
    const request = parsed.data;
    return this.ctx.storage.transactionSync(() => {
      const selected = this.managementExecution(binding.installationId, binding.ownerKey);
      if (!selected.ok || !this.applicationStateCurrent(binding) || !canDelegateCatalogReview(binding.human, selected.value)) {
        return { status: 'denied' } as const;
      }
      const manifest = parsePinnedOperatorManifest(selected.value.manifestJson, selected.value.operator.repositoryUrl);
      const page = this.reviewCandidates(binding, manifest.id, request);
      if (request.operation === 'pending') return page;
      const { pin, decision, reason } = request;
      const item = page.items[0];
      if (!item || !sameApplicationValue(item.pin, pin) || decision === 'approve' && !item.valid) return { status: 'conflict' } as const;
      const result = this.#decideSubmission({ ...pin, decision }, mode, routes);
      if (!result.ok) return { status: 'conflict' } as const;
      const review: AutomaticReview = { decision, reason, manager: binding.human.email, at: new Date().toISOString(),
        reviewerId: binding.operatorId, reviewerReleaseId: binding.releaseId, activityId: binding.activityId };
      const { revision } = result.value;
      this.ctx.storage.sql.exec('INSERT INTO operator_automatic_reviews VALUES(?,?,?)', pin.id, revision,
        JSON.stringify({ review, pin, reviewerDigest: binding.bundleDigest, generation: binding.generation, installationId: binding.installationId }));
      return { status: decision === 'approve' ? 'approved' : 'flagged', revision } as const;
    });
  }

  private latestApproval(operatorId: string) {
    const row = this.ctx.storage.sql.exec<{ data: string; publishedAt: string | null }>(
      `SELECT s.data, json_extract(r.data,'$.publishedAt') publishedAt ${approvedCopies}
       AND s.operator_id=? ${approvalOrder} LIMIT 1`, operatorId).toArray()[0];
    return row && { record: JSON.parse(row.data) as SubmissionRecord, publishedAt: row.publishedAt };
  }

  private approvedCatalogSummary(state: ManagementOperatorState, latest: { record: SubmissionRecord; publishedAt: string | null }, controlsRevision: number) {
    const { record, publishedAt } = latest;
    const { name, description, version, repositoryUrl, source } = record.facts;
    return { id: state.id, revision: state.revision, displayName: state.displayName, catalogOnly: true as const, profile: state.profile,
      name, description, version, repositoryUrl, source, approved: true as const,
      ...(source === 'github-release' && publishedAt && { updatePin: { releaseId: record.id, controlsRevision, publishedAt } }),
      publication: this.catalogPublication(state.id, record.id) ?? null };
  }

  /** A separate read path keeps reviewed definitions out of central management and acquisition. */
  async getApprovedCatalogDetail(operatorId: string, actor: SubmissionActor) {
    if (!operatorDeployment(this.env as Env) || !actor.platformAdmin || actor.human.expiresAt * 1000 <= Date.now()) return null;
    const controls = this.managementControls();
    const latest = this.latestApproval(operatorId);
    if (!latest) return null;
    const state = this.managementState(operatorId, undefined, latest.record.id);
    if (!state?.catalogOnly) return null;
    const releases = [];
    const publications: CatalogPublication[] = [];
    const rows = this.ctx.storage.sql.exec<{ data: string; release_data: string; manifest: string }>(
      `SELECT s.data, r.data release_data, r.manifest ${approvedCopies} AND s.operator_id=? ${approvalOrder}`, operatorId);
    for (const row of rows) {
      const item = JSON.parse(row.data) as SubmissionRecord;
      const release = JSON.parse(row.release_data) as ManagementRelease;
      releases.push({ ...item.facts, id: item.id, approved: true as const,
        valid: this.publishable(state, release, row.manifest, controls, item) && this.bundleMatches(release.bundleDigest) });
      const publication = this.catalogPublication(operatorId, item.id);
      if (publication) publications.push(publication);
    }
    return { operator: { ...this.approvedCatalogSummary(state, latest, controls.revision),
      ...(state.catalogListing?.removed && { catalogRemoved: true as const }) }, releases, catalog: { controlsRevision: controls.revision, publications } };
  }

  /** Both sides of GitHub I/O use the approved Catalog copy, even if its creator is no longer present. */
  private catalogUpdateBase(operatorId: string, pin: CatalogUpdatePin, actor: SubmissionActor) {
    const mode = operatorDeployment(this.env as Env);
    if (!mode || !actor.platformAdmin) return { ok: false, reason: 'not-found' } as const;
    const controls = this.managementControls();
    const record = this.latestApproval(operatorId)?.record;
    if (!record?.approval || record.facts.source !== 'github-release') return { ok: false, reason: 'not-found' } as const;
    const state = this.managementState(operatorId, undefined, record.id);
    if (!state?.catalogOnly || state.profile !== 'dispatcher' || typeof state.repositoryId !== 'number' || !state.approvedWorkflow) {
      return { ok: false, reason: 'not-found' } as const;
    }
    const fence = this.managementFence(state, { operatorRevision: pin.revision, controlsRevision: pin.controlsRevision,
      expiresAt: actor.human.expiresAt * 1000 });
    if (fence && !fence.ok) return fence;
    if (pin.releaseId !== record.id) return { ok: false, reason: 'revision-conflict' } as const;
    const row = this.ctx.storage.sql.exec<{ data: string; manifest: string }>(
      'SELECT data,manifest FROM operator_releases WHERE id=? AND operator_id=?', record.id, operatorId).one();
    const release = JSON.parse(row.data) as ManagementRelease;
    const source = { ...packageSource(state), repositoryId: state.repositoryId, approvedWorkflow: state.approvedWorkflow };
    if (!sameApplicationValue(source, record.source) || record.operatorId !== operatorId || release.operatorId !== operatorId
      || !release.approved || release.id !== record.id || !release.publishedAt || !release.githubReleaseId
      || release.repositoryId !== source.repositoryId || release.sourceRevision !== source.sourceRevision
      || release.provenance.workflowId !== source.approvedWorkflow.id || release.provenance.workflowRef !== source.approvedWorkflow.ref
      || release.bundleDigest !== record.facts.bundleDigest || release.manifestDigest !== record.facts.manifestDigest
      || record.approval.fingerprint !== packageFingerprint(source, release, row.manifest)) {
      return { ok: false, reason: 'artifact-unapproved' } as const;
    }
    return { ok: true, value: { mode, state, source, release, manifest: row.manifest, record, controls } } as const;
  }

  async getCatalogUpdateSource(operatorId: string, pin: CatalogUpdatePin, actor: SubmissionActor) {
    const base = this.catalogUpdateBase(operatorId, pin, actor);
    return base.ok ? { ok: true as const, value: base.value.source } : base;
  }

  /** A creator and a Catalog administrator must not approve two copies of one build. */
  private conflictingCatalogReview(operatorId: string, release: ManagementRelease, updatesOnly = false) {
    return this.ctx.storage.sql.exec(`SELECT 1 FROM operator_submissions s JOIN operator_releases r
      ON r.id=CASE WHEN json_extract(s.data,'$.status')='approved' THEN s.id ELSE json_extract(s.data,'$.originalReleaseId') END
      WHERE s.operator_id=? AND (?=0 OR json_type(s.data,'$.catalogUpdate')='true') AND (
        json_extract(r.data,'$.githubReleaseId')=? OR json_extract(r.data,'$.tagName')=? OR
        json_extract(r.data,'$.sourceCommit')=? OR json_extract(r.data,'$.bundleDigest')=?) LIMIT 1`,
      operatorId, Number(updatesOnly), release.githubReleaseId ?? null, release.tagName ?? null, release.sourceCommit, release.bundleDigest).toArray().length > 0;
  }

  async reviewCatalogUpdate(operatorId: string, command: CatalogUpdateCommand, actor: SubmissionActor,
    github: PrivateGithubPackage, routes: string[]): Promise<OperatorRegistryResult<CatalogUpdateResult>> {
    this.managementSchema();
    return this.ctx.storage.transactionSync(() => {
      const base = this.catalogUpdateBase(operatorId, command, actor);
      if (!base.ok) return base;
      const { state, controls, mode } = base.value;
      if (!this.bundleMatches(base.value.release.bundleDigest)) return { ok: false, reason: 'artifact-unapproved' };
      const policy = this.packagePolicy(github.release.requestedCapabilities, controls, mode, routes);
      if (!this.withinManagementCeiling(policy, controls)) return { ok: false, reason: 'artifact-unapproved' };
      const update = catalogUpdateCandidate(base.value, github, command, controls, policy);
      if (!update.ok) return update;
      if (!update.value) return command.action === 'check' ? { ok: true, value: { candidate: null } } : { ok: false, reason: 'revision-conflict' };
      const { release, record, candidate } = update.value;
      if (this.conflictingCatalogReview(operatorId, release)) return { ok: false, reason: 'already-exists' };
      if (command.action === 'check') return { ok: true, value: { candidate } };
      if (command.fingerprint !== candidate.fingerprint) return { ok: false, reason: 'revision-conflict' };
      if (command.action === 'assess') {
        return { ok: true, value: assessCatalogUpdate(base.value.record.facts, candidate, github.bundleBytes) };
      }
      if (command.action !== 'approve') return { ok: false, reason: 'not-found' };
      const sql = this.ctx.storage.sql;
      this.storeBundle(release.bundleDigest, github.bundleBytes);
      if (!this.bundleMatches(release.bundleDigest)) throw new ValidationError('Stored package mismatch');
      sql.exec('INSERT INTO operator_releases VALUES(?,?,?,?)', release.id, operatorId, JSON.stringify(release), github.manifestJson);
      sql.exec('INSERT INTO operator_submissions VALUES(?,?,?)', record.id, operatorId, JSON.stringify(record));
      this.indexManagementSearch(state);
      return { ok: true, value: { releaseId: release.id, fingerprint: candidate.fingerprint } };
    });
  }

  #administratorEntry(operatorId: string, mode: 'enterprise' | 'onboarding') {
    const row = this.ctx.storage.sql.exec<{ data: string; enabled: number }>(`SELECT c.data,c.enabled FROM operator_catalog c WHERE c.id=?
      AND json_type(c.data,'$.privateOwnerKey') IS NULL AND ${administratorDefinition}`, operatorId).toArray()[0];
    if (!row) return;
    const state = JSON.parse(row.data) as ManagementOperatorState;
    if (state.id !== operatorId || mode === 'onboarding' && state.profile !== 'dispatcher') return;
    return { state, enabled: row.enabled };
  }

  /** Rename the definition only. A Catalog label is never package metadata, an ACL or an installation name. */
  async setCatalogDisplayName(operatorId: string, command: { revision: number; controlsRevision: number; displayName: string },
    actor: SubmissionActor): Promise<OperatorRegistryResult<{ revision: number }>> {
    const mode = operatorDeployment(this.env as Env);
    if (!mode || !actor.platformAdmin) return { ok: false, reason: 'not-found' };
    this.managementSchema();
    return this.ctx.storage.transactionSync(() => {
      const sql = this.ctx.storage.sql;
      const state = this.#administratorEntry(operatorId, mode)?.state;
      if (!state) return { ok: false, reason: 'not-found' };
      const fence = this.managementFence(state, { operatorRevision: command.revision, controlsRevision: command.controlsRevision,
        expiresAt: actor.human.expiresAt * 1000 });
      if (fence) return fence;
      const updated = { ...state, revision: state.revision + 1, displayName: command.displayName };
      sql.exec('UPDATE operator_catalog SET data=? WHERE id=?', JSON.stringify(updated), operatorId);
      this.indexManagementSearch(updated);
      return { ok: true, value: { revision: updated.revision } };
    });
  }

  private catalogPublication(operatorId: string, releaseId: string): CatalogPublication | undefined {
    const row = this.ctx.storage.sql.exec<{ data: string }>('SELECT data FROM operator_publications WHERE operator_id=? AND release_id=?',
      operatorId, releaseId).toArray()[0];
    return row && JSON.parse(row.data) as CatalogPublication;
  }

  /** Administrator detail only. No user configurations, credentials or Activity data. */
  async getCatalogPublications(operatorId: string): Promise<CatalogPublication[]> {
    if (!this.managementState(operatorId)) return [];
    return this.ctx.storage.sql.exec<{ data: string }>('SELECT data FROM operator_publications WHERE operator_id=? ORDER BY release_id',
      operatorId).toArray().map(row => JSON.parse(row.data) as CatalogPublication);
  }

  private publishable(state: ManagementOperatorState, release: ManagementRelease, manifestJson: string, controls: ManagementControls,
    item = state.catalogOnly ? this.submission(release.id) : undefined): boolean {
    if (state.catalogListing?.removed) return false;
    if (state.catalogOnly) {
      return !!item && item.status === 'approved' && item.operatorId === state.id && release.operatorId === state.id
        && !!item.approval && item.approval.fingerprint === packageFingerprint(state, release, manifestJson)
        && this.withinManagementCeiling(item.approval.policy, controls)
        && sameApplicationValue(submittedPackage(state, release, manifestJson, controls, item.facts.description), item.facts);
    }
    if (state.profile !== 'dispatcher' || state.privateOwnerKey || !controls.permissions || !controls.capabilityLimits
      || !state.approvedWorkflow || !release.approved || release.applicationVersion !== 3 || !release.githubReleaseId
      || release.operatorId !== state.id || release.sourceRevision !== state.sourceRevision || release.repositoryId !== state.repositoryId
      || release.provenance.workflowId !== state.approvedWorkflow.id || release.provenance.workflowRef !== state.approvedWorkflow.ref
      || !/^[a-f0-9]{40}$/.test(release.provenance.compilerCommit ?? '') || !this.withinManagementCeiling(state.policy, controls)
      || !release.requestedCapabilities.every(name => state.policy.capabilities.includes(name))) return false;
    const manifest = parsePinnedOperatorManifest(manifestJson, state.repositoryUrl);
    if (manifest.artifact.sha256 !== release.bundleDigest || manifest.profile !== 'dispatcher'
      || !sameApplicationValue(manifest.requiredCapabilities, release.requestedCapabilities)
      || sourceRestriction(controls.capabilityLimits.curated, release.requestedCapabilities, !!manifest.application?.githubWriteRepositoriesPath)) return false;
    return this.ctx.storage.sql.exec(`SELECT id FROM operator_installations WHERE operator_id=? AND ${centralInstallation}
      AND enabled=1 AND json_extract(data, '$.releaseId')=? AND json_extract(data, '$.approvedSourceRevision')=?
      AND EXISTS (SELECT 1 FROM operator_bytes WHERE digest=?) LIMIT 1`, state.id, release.id, state.sourceRevision, release.bundleDigest).toArray().length > 0;
  }

  /** Bind confirmation to all live version audiences, including older approvals. No principal data in the list token. */
  private catalogWithdrawal(state: ManagementOperatorState, controlsRevision: number): CatalogWithdrawal | undefined {
    const versions = this.ctx.storage.sql.exec<{ release_id: string; revision: number }>(
      `SELECT release_id, json_extract(data,'$.revision') revision FROM operator_publications
       WHERE operator_id=? AND json_extract(data,'$.audience.mode')!='nobody' ORDER BY release_id`, state.id).toArray();
    if (!versions.length) return;
    return { revision: state.revision, controlsRevision, count: versions.length,
      fingerprint: packageHash(JSON.stringify([state.id, versions.map(row => [row.release_id, row.revision])])) };
  }

  /** Approvals and shared enablement can change without advancing the Operator revision.
   * Bind every immutable release ID, including unpublished and withdrawn versions, but no personal pins. */
  private catalogActions(state: ManagementOperatorState, enabled: number, controlsRevision: number) {
    const withdrawal = this.catalogWithdrawal(state, controlsRevision);
    const versions = this.ctx.storage.sql.exec(`SELECT r.id, json_extract(r.data,'$.approved') approved,
        json_extract(p.data,'$.revision') publicationRevision FROM operator_releases r
      LEFT JOIN operator_publications p ON p.operator_id=r.operator_id AND p.release_id=r.id
      WHERE r.operator_id=? ORDER BY r.id`, state.id).toArray();
    const listing: CatalogListingCommand = { action: state.catalogListing?.removed ? 'restore' : 'remove',
      revision: state.revision, controlsRevision, count: withdrawal?.count ?? 0,
      fingerprint: packageHash(JSON.stringify([state.id, state.revision, controlsRevision, state.catalogListing?.revision ?? 0,
        enabled, versions, withdrawal?.fingerprint])) };
    return { listing, ...(withdrawal && { withdrawal }) };
  }

  #withdrawPublications(operatorId: string) {
    this.ctx.storage.sql.exec(`UPDATE operator_publications SET data=json_set(data,
      '$.revision', json_extract(data, '$.revision')+1, '$.audience', json(?))
      WHERE operator_id=? AND json_extract(data,'$.audience.mode')!='nobody'`,
      JSON.stringify({ mode: 'nobody', users: [], groups: [] }), operatorId);
  }

  async setCatalogListing(operatorId: string, command: CatalogListingCommand,
    actor: SubmissionActor): Promise<OperatorRegistryResult<{ removed: boolean; withdrawn: number }>> {
    const mode = operatorDeployment(this.env as Env);
    if (!mode || !actor.platformAdmin) return { ok: false, reason: 'not-found' };
    this.managementSchema();
    return this.ctx.storage.transactionSync(() => {
      const entry = this.#administratorEntry(operatorId, mode);
      if (!entry) return { ok: false, reason: 'not-found' };
      const { state, enabled } = entry;
      const fence = this.managementFence(state, { operatorRevision: command.revision, controlsRevision: command.controlsRevision,
        expiresAt: actor.human.expiresAt * 1000 });
      if (fence) return fence;
      const { listing } = this.catalogActions(state, enabled, command.controlsRevision);
      if (listing.action !== command.action || listing.count !== command.count || listing.fingerprint !== command.fingerprint
        || command.action === 'restore' && listing.count !== 0) return { ok: false, reason: 'revision-conflict' };
      const removed = command.action === 'remove';
      if (removed && listing.count) this.#withdrawPublications(operatorId);
      const catalogListing = { removed, revision: (state.catalogListing?.revision ?? 0) + 1 };
      this.ctx.storage.sql.exec('UPDATE operator_catalog SET data=? WHERE id=?', JSON.stringify({ ...state, catalogListing }), operatorId);
      return { ok: true, value: { removed, withdrawn: listing.count } };
    });
  }

  async withdrawCatalogOperator(operatorId: string, command: CatalogWithdrawal,
    actor: SubmissionActor): Promise<OperatorRegistryResult<{ withdrawn: number }>> {
    if (!operatorDeployment(this.env as Env) || !actor.platformAdmin) return { ok: false, reason: 'not-found' };
    this.managementSchema();
    return this.ctx.storage.transactionSync(() => {
      const state = this.managementState(operatorId, undefined, this.latestApproval(operatorId)?.record.id);
      if (!state || state.profile !== 'dispatcher') return { ok: false, reason: 'not-found' };
      const fence = this.managementFence(state, { operatorRevision: command.revision, controlsRevision: command.controlsRevision,
        expiresAt: actor.human.expiresAt * 1000 });
      if (fence) return fence;
      const current = this.catalogWithdrawal(state, command.controlsRevision);
      if (!current || current.count !== command.count || current.fingerprint !== command.fingerprint) {
        return { ok: false, reason: 'revision-conflict' };
      }
      this.#withdrawPublications(operatorId);
      return { ok: true, value: { withdrawn: current.count } };
    });
  }

  async setCatalogPublication(operatorId: string, command: PublicationCommand,
    actor: { platformAdmin: boolean; human: VerifiedHumanAccessClaims }): Promise<OperatorRegistryResult<{ revision: number }>> {
    const mode = operatorDeployment(this.env as Env);
    if (!mode || !actor.platformAdmin) return { ok: false, reason: 'not-found' };
    this.managementSchema();
    return this.ctx.storage.transactionSync(() => {
      const state = this.managementState(operatorId, undefined, command.releaseId);
      if (!state || state.profile !== 'dispatcher') return { ok: false, reason: 'not-found' };
      const fence = this.managementFence(state, { operatorRevision: command.revision, controlsRevision: command.controlsRevision,
        expiresAt: actor.human.expiresAt * 1000 });
      if (fence) return fence;
      const { releaseId, audience, bundleDigest, manifestDigest } = command;
      const previous = this.catalogPublication(operatorId, releaseId);
      if ((previous?.revision ?? 0) !== command.publicationRevision) return { ok: false, reason: 'revision-conflict' };
      for (const group of audience.groups) {
        if (mode !== 'enterprise') return { ok: false, reason: 'not-found' };
        if (previous?.audience.groups.some(saved => saved.id === group.id && saved.issuer === group.issuer)) continue;
        if (group.issuer !== actor.human.issuer || !actor.human.groups?.includes(group.id)) return { ok: false, reason: 'not-found' };
      }
      const sql = this.ctx.storage.sql;
      const row = sql.exec<{ data: string; manifest: string }>('SELECT data,manifest FROM operator_releases WHERE operator_id=? AND id=?',
        operatorId, releaseId).toArray()[0];
      if (!row) return { ok: false, reason: 'not-found' };
      const release = JSON.parse(row.data) as ManagementRelease;
      if (release.id !== releaseId || release.bundleDigest !== bundleDigest || release.manifestDigest !== manifestDigest
        || (audience.mode === 'nobody' ? !previous : !this.publishable(state, release, row.manifest, this.managementControls())
          || state.catalogOnly && !this.bundleMatches(release.bundleDigest))) {
        return { ok: false, reason: 'artifact-unapproved' };
      }
      const value: CatalogPublication = { releaseId, audience, bundleDigest, manifestDigest, revision: command.publicationRevision + 1 };
      sql.exec('INSERT OR REPLACE INTO operator_publications VALUES(?,?,?)', operatorId, releaseId, JSON.stringify(value));
      return { ok: true, value: { revision: value.revision } };
    });
  }

  private activePublication(state: ManagementOperatorState, release: ManagementRelease, manifestJson: string, controls: ManagementControls,
    publication = this.catalogPublication(state.id, release.id), submitted?: SubmissionRecord) {
    const mode = operatorDeployment(this.env as Env);
    if (!mode || !publication || publication.releaseId !== release.id || publication.audience.mode === 'nobody'
      || mode === 'onboarding' && publication.audience.groups.length || publication.bundleDigest !== release.bundleDigest
      || publication.manifestDigest !== release.manifestDigest || !this.publishable(state, release, manifestJson, controls, submitted)) return null;
    return publication;
  }

  private catalogPin(operatorId: string, ownerKey: string) {
    const row = this.ctx.storage.sql.exec<{ data: string }>(`SELECT data FROM operator_installations WHERE operator_id=?
      AND json_extract(data, '$.personalOwnerKey')=? AND json_type(data, '$.catalog')='true' LIMIT 1`, operatorId, ownerKey).toArray()[0];
    return row && this.parseManagementInstallation(row.data);
  }

  /** Owner-only, independent of both search and pagination. Never rank by tag, approval or opaque ID. */
  private catalogUpdates(human: VerifiedHumanAccessClaims, ownerKey: string, controls: ManagementControls, operatorId?: string) {
    const updates = new Map<string, { id: string; revision: number; update: CatalogUpdate }>();
    const mode = operatorDeployment(this.env as Env);
    if (!mode || !controls.capabilityLimits || !(human.expiresAt * 1000 > Date.now())
      || !operatorRights(human, controls, mode === 'onboarding').use) return updates;
    const sql = this.ctx.storage.sql;
    const pins = sql.exec<{ id: string; publicationRevision: number }>(`SELECT i.id, json_extract(pin.data,'$.revision') publicationRevision
      FROM operator_installations i JOIN operator_publications pin ON pin.operator_id=i.operator_id AND pin.release_id=json_extract(i.data,'$.releaseId')
      JOIN operator_releases old ON old.operator_id=i.operator_id AND old.id=pin.release_id
      WHERE json_extract(i.data,'$.personalOwnerKey')=? AND json_type(i.data,'$.catalog')='true'
      AND (? IS NULL OR i.operator_id=?) AND EXISTS (SELECT 1 FROM operator_publications p
        JOIN operator_releases r ON r.operator_id=p.operator_id AND r.id=p.release_id
        WHERE p.operator_id=i.operator_id AND ${publicationAudience}
          AND julianday(json_extract(r.data,'$.publishedAt')) > julianday(json_extract(old.data,'$.publishedAt')))`,
      ownerKey, operatorId ?? null, operatorId ?? null, ...publicationPrincipals(human));
    for (const { id, publicationRevision } of pins) {
      const current = this.managementSelection(id, ownerKey);
      if (!current.ok || !canInvokeOperator(human, current.value.operator)) continue;
      const { installation, release: from } = current.value;
      if (!installation.catalog || installation.personalOwnerKey !== ownerKey || installation.releaseId !== from.id
        || !from.githubReleaseId || !from.tagName || !from.publishedAt) continue;
      const baseline = Date.parse(from.publishedAt);
      let latest = baseline;
      let target: CatalogUpdate | undefined;
      const candidates = sql.exec<{ data: string; manifest: string; publication: string }>(`SELECT r.data, r.manifest, p.data publication
        FROM operator_publications p JOIN operator_releases r ON r.operator_id=p.operator_id AND r.id=p.release_id
        WHERE p.operator_id=? AND julianday(json_extract(r.data,'$.publishedAt')) > julianday(?) AND ${publicationAudience}
        AND EXISTS (SELECT 1 FROM operator_bytes WHERE digest=json_extract(r.data,'$.bundleDigest'))`,
        installation.operatorId, from.publishedAt, ...publicationPrincipals(human));
      for (const row of candidates) {
        const release = JSON.parse(row.data) as ManagementRelease;
        if (!release.githubReleaseId || release.githubReleaseId === from.githubReleaseId || !release.tagName
          || release.tagName === from.tagName || !release.publishedAt) continue;
        const time = Date.parse(release.publishedAt);
        if (!(time > baseline) || time < latest) continue;
        const state = this.managementState(installation.operatorId, undefined, release.id);
        const publication = JSON.parse(row.publication) as CatalogPublication;
        if (!state || !inOperatorAudience(human, publication.audience)
          || !this.activePublication(state, release, row.manifest, controls, publication)) continue;
        // Equal latest timestamps have no authoritative tie-breaker. Manual switches remain available.
        target = time === latest ? undefined : { releaseId: release.id, version: release.tagName,
          fromReleaseId: from.id, fromPublicationRevision: publicationRevision };
        latest = time;
      }
      if (target) updates.set(installation.operatorId, { id, revision: installation.revision, update: target });
    }
    return updates;
  }

  /** Return only a count and the current inventory page’s matching, revision-bound offers. */
  async installationUpdates(human: VerifiedHumanAccessClaims, ids: string[]) {
    const ownerKey = await operatorOwnerKey(human);
    const updates = this.catalogUpdates(human, ownerKey, this.managementControls());
    return { total: updates.size, items: [...updates.values()].filter(item => ids.includes(item.id)) };
  }

  /** The current identity is the only search principal. Never project grants, stored settings or acquisition secrets. */
  async listPublishedReleases(input: { human: VerifiedHumanAccessClaims; search: string; cursor: string | null; release: string | null; updates?: boolean })
    : Promise<{ items: CatalogCard[]; cursor: string | null; total: number; updateCount?: number } | null> {
    const ownerKey = await operatorOwnerKey(input.human);
    const mode = operatorDeployment(this.env as Env);
    const controls = this.managementControls();
    const rights = operatorRights(input.human, controls, mode === 'onboarding');
    if (!mode || !rights.use) return null;
    if (!controls.capabilityLimits) return input.release || input.cursor ? null : { items: [], total: 0, cursor: null };
    const limits = controls.capabilityLimits.curated;
    const sql = this.ctx.storage.sql;
    const items: CatalogCard[] = [];
    const updates = this.catalogUpdates(input.human, ownerKey, controls);
    // Index package facts and the revision-bound display name. Evaluate the live audience on every query;
    // never index a principal, grant, installation or per-user decision.
    const candidates = `FROM operator_publications p JOIN operator_catalog c ON c.id=p.operator_id
      JOIN operator_releases r ON r.id=p.release_id AND r.operator_id=p.operator_id
      LEFT JOIN operator_publication_search x ON x.release_id=p.release_id
        AND x.operator_revision=json_extract(c.data,'$.revision') AND x.publication_revision=json_extract(p.data,'$.revision')
        AND x.controls_revision=?
      WHERE json_type(c.data, '$.privateOwnerKey') IS NULL AND ${publicationAudience}
        AND (?='enterprise' OR json_array_length(p.data,'$.audience.groups')=0)
        AND (? IS NULL OR p.release_id=?)${input.updates ? ' AND p.release_id IN (SELECT value FROM json_each(?))' : ''}`;
    const params = [controls.revision, ...publicationPrincipals(input.human), mode, input.release, input.release];
    if (input.updates) params.push(JSON.stringify([...updates.values()].map(item => item.update.releaseId)));
    const fields = 'c.data definition, r.data, r.manifest, p.data publication';
    type Row = { definition: string; data: string; manifest: string; publication: string };
    const read = (row: Row) => {
      const state = JSON.parse(row.definition) as ManagementOperatorState;
      const release = JSON.parse(row.data) as ManagementRelease;
      const publication = JSON.parse(row.publication) as CatalogPublication;
      const submitted = state.catalogOnly ? this.submission(release.id) : undefined;
      const active = this.activePublication(state, release, row.manifest, controls, publication, submitted);
      const manifest = active && parsePinnedOperatorManifest(row.manifest, state.repositoryUrl);
      const description = submitted?.facts.description ?? manifest?.description ?? '';
      const version = release.tagName ?? `GitHub release #${release.githubReleaseId}`;
      if (submitted?.approval) state.policy = submitted.approval.policy;
      return { state, release, publication, manifest, description, version };
    };
    // Rebuild only missing or invalidated search entries, in bounded batches. A null entry
    // records an ineligible pin until its operator, approval or policy changes again.
    let after = '';
    for (;;) {
      const stale = sql.exec<Row & { id: string }>(`SELECT p.release_id id, ${fields} ${candidates}
        AND x.release_id IS NULL AND p.release_id>? ORDER BY p.release_id LIMIT 8`, ...params, after).toArray();
      for (const row of stale) {
        const { state, publication, manifest, description, version } = read(row);
        const terms = manifest && JSON.stringify([manifest.name, state.displayName ?? '', description, version, state.repositoryUrl]
          .map(value => value.toLowerCase()));
        sql.exec('INSERT OR REPLACE INTO operator_publication_search VALUES(?,?,?,?,?)',
          row.id, state.revision, publication.revision, controls.revision, terms);
        after = row.id;
      }
      if (stale.length < 8) break;
    }
    const filtered = `${candidates} AND x.terms IS NOT NULL
      AND (?='' OR EXISTS (SELECT 1 FROM json_each(x.terms) WHERE instr(value,?)>0))`;
    const args = [...params, input.search, input.search.toLowerCase()];
    const { total, found } = sql.exec<{ total: number; found: number }>(`SELECT count(*) total,
      count(*) FILTER (WHERE p.release_id=?) found ${filtered}`, input.cursor, ...args).one();
    if (input.cursor && !found || input.release && !total) return null;
    const rows = sql.exec<Row>(`SELECT ${fields} ${filtered} AND p.release_id>? ORDER BY p.release_id LIMIT 6`, ...args, input.cursor ?? '');
    let more = false;
    for (const row of rows) {
      if (items.length === 5) { more = true; break; }
      const { state, release, publication, manifest, description, version } = read(row);
      if (!manifest || !inOperatorAudience(input.human, publication.audience)) return null;
      const pin = this.catalogPin(state.id, ownerKey);
      let installed: CatalogCard['installed'] = null;
      if (pin?.releaseId) {
        const existing = this.managementSelection(pin.id, ownerKey);
        if (existing.ok && canInvokeOperator(input.human, existing.value.operator)) {
          const old = existing.value.release;
          installed = { id: pin.id, revision: pin.revision, releaseId: old.id, version: old.tagName ?? `GitHub release #${old.githubReleaseId}`,
            permissions: catalogPermissions(parsePinnedOperatorManifest(existing.value.manifestJson, state.repositoryUrl), limits) };
        } else {
          // The owner can replace a withdrawn pin, but must not learn restricted release metadata.
          installed = { id: pin.id, revision: pin.revision, releaseId: '', version: 'Unavailable version', permissions: [] };
        }
      }
      const offer = updates.get(state.id);
      const update = offer && installed && offer.id === installed.id && offer.revision === installed.revision
        && offer.update.fromReleaseId === installed.releaseId && offer.update.releaseId === release.id ? offer.update : undefined;
      if (input.updates && !update) return null;
      items.push({ operatorId: state.id, releaseId: release.id, revision: state.revision, controlsRevision: controls.revision,
        ...(update && { update }), publicationRevision: publication.revision, name: state.displayName ?? manifest.name,
        ...(state.displayName && { packageName: manifest.name }), description, version,
        bundleDigest: release.bundleDigest, repositoryUrl: state.repositoryUrl, ...packageAccess(manifest, limits),
        limits: { automatic: !!manifest.application?.schedule && rights.schedule && limits.automatic,
          operationLimit: effectiveOperationLimit(state.policy), sourceResponseBytes: effectiveSourceResponseBytes(state.policy),
          ...(manifest.requiredCapabilities.includes('inference') && { inferenceRequestBytes: effectiveInferenceRequestBytes(state.policy) }) }, installed });
    }
    return { items, total, cursor: more ? items[items.length - 1].releaseId : null,
      ...(!input.release && !input.updates && updates.size > 0 && { updateCount: updates.size }) };
  }

  private agentRequest(ref: { bucket: string; sessionId: string }): AgentRequest | null {
    this.managementSchema();
    const row = this.ctx.storage.sql.exec<{ data: string }>('SELECT data FROM operator_agent_requests WHERE bucket=? AND session_id=?',
      ref.bucket, ref.sessionId).toArray()[0];
    return row ? JSON.parse(row.data) : null;
  }

  private saveAgentRequest(value: AgentRequest) {
    this.ctx.storage.sql.exec('INSERT OR REPLACE INTO operator_agent_requests VALUES(?,?,?)', value.bucket, value.sessionId, JSON.stringify(value));
  }

  /** One high-water mark per workspace. Keep it after a grant is revoked, without retaining its secret. */
  private advanceAgentOrder(ref: Pick<AgentRequest, 'bucket' | 'sessionId' | 'generation' | 'submission'>) {
    const submitted = Number(ref.submission.split('.')[1]);
    return this.ctx.storage.sql.exec(`INSERT INTO operator_agent_order VALUES(?,?,?,?)
      ON CONFLICT(bucket,session_id) DO UPDATE SET generation=excluded.generation, submitted=excluded.submitted
      WHERE excluded.generation > generation OR (excluded.generation = generation AND excluded.submitted > submitted)
      RETURNING submitted`, ref.bucket, ref.sessionId, ref.generation, submitted).toArray().length === 1;
  }

  private readonly proposals = new AgentProposalStore();

  /** A proposal turn consumes the same submission order as a private grant, never the grant itself. */
  async openAgentProposals(ref: ProposalRef, ownerKey: string, authExpiresAt: number) {
    const deployment = operatorDeployment(this.env as Env);
    const expiresAt = Math.min(authExpiresAt, Date.now() + 15 * 60_000);
    if (!deployment || !Number.isSafeInteger(expiresAt) || expiresAt <= Date.now() || !this.proposals.canReplace(ref, ownerKey, true)) return null;
    const opened = this.ctx.storage.transactionSync(() => {
      const existing = this.agentRequest(ref);
      if (existing && (existing.ownerKey !== ownerKey || existing.generation > ref.generation) || !this.advanceAgentOrder(ref)) return false;
      if (existing) this.ctx.storage.sql.exec('DELETE FROM operator_agent_requests WHERE bucket=? AND session_id=?', ref.bucket, ref.sessionId);
      return true;
    });
    if (!opened) return null;
    this.proposals.open(ref, ownerKey, deployment, expiresAt);
    return { expiresAt };
  }

  async waitAgentProposal(ref: ProposalRef, message: ProposalPoll) {
    return this.proposals.wait(ref, message, operatorDeployment(this.env as Env));
  }

  async exchangeAgentProposal(ref: ProposalRef, message: ProposalMessage) {
    const deployment = operatorDeployment(this.env as Env);
    const reply = this.proposals.exchange(ref, message, deployment);
    if (!deployment || reply || message.kind !== 'close') return reply;
    // An authenticated close can overtake its open. Fence late issuance, never remove a different turn or grant.
    if (!this.proposals.canReplace(ref, message.ownerKey)) return null;
    const existing = this.agentRequest(ref);
    if (existing && existing.ownerKey !== message.ownerKey) return null;
    return this.advanceAgentOrder(ref) ? { closed: true as const } : null;
  }

  /** Parent-only. A later browser request supersedes the previous grant, never its installation. */
  async bindAgentRequest(value: AgentRequest, human: VerifiedHumanAccessClaims) {
    const owner = await operatorOwnerKey(human);
    return this.ctx.storage.transactionSync(() => {
      const existing = this.agentRequest(value);
      const controls = this.managementControls();
      const mode = operatorDeployment(this.env as Env);
      const rights = operatorRights(human, controls, mode === 'onboarding');
      if (!mode || !rights.use || !rights.createPrivate || !controls.capabilityLimits || (!value.scope.githubSource && !controls.localCompilerCommit)
        || controls.revision !== value.controlsRevision || owner !== value.ownerKey || value.revision !== 0
        || value.installationId || value.activityId || value.build || value.expiresAt !== human.expiresAt * 1000 || value.expiresAt <= Date.now()
        || existing && (existing.generation > value.generation || existing.ownerKey !== owner)
        || !this.proposals.canReplace(value, owner) || !this.advanceAgentOrder(value)) return false;
      this.saveAgentRequest(value);
      this.proposals.supersede(value);
      return true;
    });
  }

  async readAgentRequest(ref: Pick<AgentRequest, 'bucket' | 'sessionId' | 'requestHash' | 'submission'>) {
    const current = this.agentRequest(ref);
    return current && current.expiresAt > Date.now() && current.requestHash === ref.requestHash && current.submission === ref.submission
      && current.controlsRevision === this.managementControls().revision ? current : null;
  }

  /** Claim before returning the prompt. Concurrent writers and a reloaded extension share this fence. */
  async advanceAgentDelivery(expected: AgentRequest, entryId?: string) {
    return this.ctx.storage.transactionSync(() => {
      const current = this.agentRequest(expected);
      if (!current?.delivery || current.revision !== 0 || current.expiresAt <= Date.now()
        || current.controlsRevision !== this.managementControls().revision || !sameApplicationValue(current, expected)
        || current.delivery.entryId || !!current.delivery.claimed !== !!entryId) return false;
      this.saveAgentRequest({ ...current, delivery: { ...current.delivery, claimed: true, ...(entryId && { entryId }) } });
      return true;
    });
  }

  async agentDelivery(ref: AgentBinding, ownerKey: string) {
    const current = this.agentRequest(ref);
    if (!current?.delivery || current.id !== ref.id || current.generation !== ref.generation || current.ownerKey !== ownerKey
      || current.expiresAt <= Date.now() || current.controlsRevision !== this.managementControls().revision) return null;
    const { destination, entryId } = current.delivery;
    return { id: current.id, generation: current.generation, destination,
      ...(entryId ? { state: 'saved', entryId } : { state: 'pending' }) };
  }

  /** A verified ordinary session may stop its exact input even before the first status response. */
  async abortAgentSubmission(ref: Pick<AgentRequest, 'bucket' | 'sessionId' | 'generation' | 'requestHash' | 'submission'> & { issuedOnly?: boolean }) {
    return this.ctx.storage.transactionSync(() => {
      const current = this.agentRequest(ref);
      if (current?.submission === ref.submission && current.generation === ref.generation && current.requestHash === ref.requestHash) {
        // A second writer failing a lookup must not cancel the first writer's claimed turn.
        if (ref.issuedOnly && current.delivery?.claimed) return null;
        this.ctx.storage.sql.exec('DELETE FROM operator_agent_requests WHERE bucket=? AND session_id=?', ref.bucket, ref.sessionId);
        return { activityId: current.activityId };
      }
      this.proposals.abort(ref);
      // Only direct input can precede issuance. An unverified panel token cannot advance the session's order.
      if (!ref.issuedOnly) this.advanceAgentOrder(ref);
      return null;
    });
  }

  async revokeAgentRequest(ref: AgentBinding, ownerKey: string) {
    return this.ctx.storage.transactionSync(() => {
      const current = this.agentRequest(ref);
      if (!current || current.id !== ref.id || current.generation !== ref.generation || current.ownerKey !== ownerKey) return null;
      this.ctx.storage.sql.exec('DELETE FROM operator_agent_requests WHERE bucket=? AND session_id=?', ref.bucket, ref.sessionId);
      return { activityId: current.activityId };
    });
  }

  /** Called inside the same transaction that changes the pin, including after asynchronous package verification. */
  private agentFence(expected: AgentRequest, ownerKey: string, step: AgentStep) {
    const current = this.agentRequest(expected);
    if (!current || !sameApplicationValue(current, expected) || current.ownerKey !== ownerKey || current.expiresAt <= Date.now()
      || (current.delivery && !current.delivery.entryId) || !allowsStep(current.scope, step) || current.controlsRevision !== this.managementControls().revision) return false;
    if (!current.installationId) return step === 'install' && current.revision === 0;
    const selected = this.managementSelection(current.installationId, ownerKey);
    if (!selected.ok) return false;
    const { installation, release } = selected.value;
    return !installation.catalog && installation.personalOwnerKey === ownerKey && installation.revision === current.revision
      && current.build === `${release.manifestDigest}.${release.bundleDigest}` && matchesAgentSource(current.scope, selected.value)
      && (step === 'install' || !current.activityId);
  }

  async reserveAgentTest(expected: AgentRequest, human: VerifiedHumanAccessClaims) {
    const owner = await operatorOwnerKey(human);
    return this.ctx.storage.transactionSync(() => {
      if (!expected.installationId || !this.agentFence(expected, owner, 'test')) return null;
      const target = this.creatorPackage(expected.installationId, human, owner);
      if (!target?.installation.enabled) return null;
      const activityId = crypto.randomUUID();
      this.saveAgentRequest({ ...expected, activityId });
      return activityId;
    });
  }

  async agentTestScope(ref: AgentBinding, activityId: string, human: VerifiedHumanAccessClaims, installationId: string, revision: number) {
    const owner = await operatorOwnerKey(human);
    const current = this.agentRequest(ref);
    if (!current || current.id !== ref.id || current.generation !== ref.generation || current.ownerKey !== owner
      || current.installationId !== installationId || current.activityId !== activityId || current.revision !== revision
      || !this.agentFence(current, owner, 'install') || current.scope.through !== 'test'
      || !this.creatorPackage(installationId, human, owner)?.installation.enabled) return null;
    return current.scope;
  }

  private personalNameTaken(ownerKey: string, name: string, exceptId?: string): boolean {
    // SQLite lower() is ASCII-only; compare the same Unicode labels the owner searches.
    const labels = this.ctx.storage.sql.exec<{ name: string }>(`SELECT json_extract(data, '$.name') AS name
      FROM operator_installations WHERE json_extract(data, '$.personalOwnerKey')=? AND id<>?`, ownerKey, exceptId ?? '');
    const folded = name.toLowerCase();
    for (const label of labels) if (label.name.toLowerCase() === folded) return true;
    return false;
  }

  /** The admission ledger outlives the short owner browsing index. Missing outcomes are unresolved. */
  private workOutstanding(installation: ManagementInstallation): boolean {
    const { sql, kv } = this.ctx.storage;
    const admissions = sql.exec<{ activity_id: string }>(`SELECT activity_id FROM operator_admissions
      WHERE json_extract(data, '$.installationId')=?`, installation.id);
    for (const { activity_id } of admissions) {
      const summary = kv.get<OperatorBrowserSummary>(`owner-activity:${installation.personalOwnerKey}:${activity_id}`);
      if (!summary || summary.activityId !== activity_id || summary.operatorId !== installation.operatorId
        || (summary.executionStatus !== 'completed' && summary.executionStatus !== 'failed')) return true;
    }
    return false;
  }

  /** Owner-only non-expanding actions. A withdrawn compiler pin must not prevent stopping a copy. */
  async changePersonalInstallation(id: string, human: VerifiedHumanAccessClaims, controlsRevision: number,
    command: { revision: number } & ({ enabled: false } | { expectedName: string; confirmed: true }
      | { expectedName: string; installationName: string })): Promise<OperatorRegistryResult<ManagementInstallation>> {
    const ownerKey = await operatorOwnerKey(human);
    this.managementSchema();
    const result = this.ctx.storage.transactionSync((): OperatorRegistryResult<ManagementInstallation> => {
      const controls = this.managementControls();
      const mode = operatorDeployment(this.env as Env);
      if (!mode || !operatorRights(human, controls, mode === 'onboarding').use || !(human.expiresAt * 1000 > Date.now())) {
        return { ok: false, reason: 'not-found' };
      }
      const copy = this.managementInstallation(id, ownerKey);
      if (!copy || copy.personalOwnerKey !== ownerKey || !copy.releaseId) return { ok: false, reason: 'not-found' };
      const operator = this.managementState(copy.operatorId, ownerKey, copy.releaseId);
      const publication = copy.catalog && this.catalogPublication(copy.operatorId, copy.releaseId);
      if (!operator || operator.profile !== 'dispatcher' || (copy.catalog
        ? !publication || !inOperatorAudience(human, publication.audience) : !canInvokeOperator(human, operator))
        || 'installationName' in command && (copy.catalog || operator.privateOwnerKey !== ownerKey)) {
        return { ok: false, reason: 'not-found' };
      }
      if (controls.revision !== controlsRevision || copy.revision !== command.revision
        || 'expectedName' in command && copy.name !== command.expectedName) return { ok: false, reason: 'revision-conflict' };
      if ('installationName' in command) {
        if (this.personalNameTaken(ownerKey, command.installationName, id)) return { ok: false, reason: 'already-exists' };
        // A label is not a new configuration revision. Keep immutable admission and audit snapshots intact.
        this.ctx.storage.sql.exec(`UPDATE operator_installations SET data=json_set(data,'$.name',?) WHERE id=?`, command.installationName, id);
        return { ok: true, value: { ...copy, name: command.installationName } };
      }
      if ('confirmed' in command && command.confirmed === true) {
        if (this.workOutstanding(copy)) return { ok: false, reason: 'activity-conflict' };
        this.ctx.storage.sql.exec('DELETE FROM operator_installations WHERE id=?', id);
        return { ok: true, value: copy };
      }
      if (!('enabled' in command) || command.enabled !== false) return { ok: false, reason: 'revision-conflict' };
      const disabled = { ...copy, revision: copy.revision + 1, enabled: false };
      this.saveInstallation(disabled);
      return { ok: true, value: disabled };
    });
    // Fence admission first. A racing reactivation on a newer revision owns its own consent.
    if (result.ok && !('installationName' in command)) {
      await retirePersonalSchedule(this.applicationScheduleContext(), id, ownerKey, command.revision);
    }
    return result;
  }

  private savePersonalPin(state: ManagementOperatorState, release: ManagementRelease, personalOwnerKey: string,
    name: string, policy: ManagementPolicy, catalog = false): ManagementInstallation {
    const value: ManagementInstallation = { id: crypto.randomUUID(), operatorId: state.id, personalOwnerKey, name, ...(catalog && { catalog: true }),
      releaseId: release.id, revision: 1, enabled: false, policy, configurationJson: '{}', approvedSourceRevision: state.sourceRevision };
    this.saveInstallation(value);
    return value;
  }

  private packagePolicy(capabilities: string[], controls: ManagementControls, mode: 'enterprise' | 'onboarding', routes: string[]) {
    const policy: ManagementPolicy = { capabilities, resourceProfileId: null,
      sourceResponseBytes: effectiveSourceResponseBytes(controls.ceiling) };
    if (capabilities.includes('inference')) {
      policy.inference = { allowedSources: mode === 'enterprise' ? ['managed', 'pi-native'] : ['pi-native'],
        routeIds: routes, defaultRouteId: null, reasoningLevels: [...PI_REASONING_LEVELS], defaultReasoningLevel: null,
        inheritUserDefaults: true };
    }
    return policy;
  }

  /** Only the authenticated parent can submit a compiler-reproduced package. Supplied repository claims are not authority. */
  async installPrivatePackage(input: { human: VerifiedHumanAccessClaims; revision: number;
    candidate: PrivatePackage | PrivateGithubPackage; routes: string[]; installationName?: string; agent?: AgentRequest }): Promise<OperatorRegistryResult<ManagementInstallation>> {
    const { human, candidate } = input;
    const { manifestJson } = candidate;
    const github = candidate.origin === 'github-release' ? candidate : null;
    const repositoryUrl = github?.repositoryUrl ?? LOCAL_PACKAGE_ENDPOINT;
    const manifest = parsePinnedOperatorManifest(manifestJson, repositoryUrl);
    validateDispatcherManifest(manifest);
    const privateOwnerKey = await operatorOwnerKey(human);
    const identity = await recoveryDigest(JSON.stringify([privateOwnerKey, manifest.id]));
    const id = github ? `github-${identity}` : `local-${identity}`;
    const repositoryId: OperatorSourceId = github?.release.repositoryId ?? `local-${identity}`;
    const agent = input.agent;
    if (agent?.installationId && (!agent.activityId || !this.env.OPERATOR_ACTIVITY
      || !await this.env.OPERATOR_ACTIVITY.getByName(agent.activityId).agentTestRepairable(privateOwnerKey, agent.installationId))) {
      return { ok: false, reason: 'revision-conflict' };
    }
    const releaseId = `build-${await recoveryDigest(JSON.stringify([id, repositoryId, candidate.origin === 'local-build'
      ? [candidate.manifestDigest, candidate.bundleDigest, candidate.compilerCommit] : candidate.release.assets]))}`;
    this.managementSchema();
    return this.ctx.storage.transactionSync(() => {
      const controls = this.managementControls();
      const mode = operatorDeployment(this.env as Env);
      const rights = operatorRights(human, controls, mode === 'onboarding');
      if (!mode || !rights.use || !rights.createPrivate || !controls.capabilityLimits
        || candidate.origin === 'local-build' && (!controls.localCompilerCommit || controls.localCompilerCommit !== candidate.compilerCommit)) {
        return { ok: false, reason: 'not-found' };
      }
      if (controls.revision !== input.revision) return { ok: false, reason: 'revision-conflict' };
      const capabilities = manifest.requiredCapabilities;
      const policy = this.packagePolicy(capabilities, controls, mode, input.routes);
      if (!this.withinManagementCeiling(policy) || sourceRestriction(controls.capabilityLimits.private,
          capabilities, !!manifest.application?.githubWriteRepositoriesPath)) return { ok: false, reason: 'artifact-unapproved' };
      if (agent && (!this.agentFence(agent, privateOwnerKey, 'install') || !allowsPackage(agent.scope, manifest, controls)
        || (agent.scope.githubSource ? github?.repositoryUrl !== `https://github.com/${agent.scope.githubSource}` : !!github))) {
        return { ok: false, reason: 'revision-conflict' };
      }
      const prior = agent?.installationId ? this.creatorPackage(agent.installationId, human, privateOwnerKey) : undefined;
      if (agent?.installationId && (!prior || prior.installation.operatorId !== id || prior.manifestName !== manifest.name
        || prior.installation.releaseId === releaseId || prior.release.bundleDigest === manifest.artifact.sha256
        || github && (prior.source.repositoryId !== repositoryId || prior.source.repositoryUrl !== repositoryUrl
          || !sameApplicationValue(prior.source.approvedWorkflow, github.approvedWorkflow)
          || prior.release.githubReleaseId === github.release.githubReleaseId || prior.release.sourceCommit === github.release.sourceCommit)
        || !sameApplicationValue(prior.installation.policy, policy)
        || this.ctx.storage.sql.exec('SELECT 1 FROM operator_releases WHERE id=?', releaseId).toArray().length)) {
        return { ok: false, reason: 'revision-conflict' };
      }
      const name = input.installationName ?? manifest.name;
      const sql = this.ctx.storage.sql;
      if (!prior && (this.personalNameTaken(privateOwnerKey, name) || sql.exec(`SELECT id FROM operator_installations
        WHERE operator_id IN (?,?) AND json_extract(data, '$.personalOwnerKey')=? LIMIT 1`,
        `local-${identity}`, `github-${identity}`, privateOwnerKey).toArray().length)) {
        return { ok: false, reason: 'already-exists' };
      }
      const state: ManagementOperatorState = { id, privateOwnerKey, revision: 1, sourceRevision: 1, repositoryId,
        repositoryUrl, githubPatCiphertext: '', approvedWorkflow: github?.approvedWorkflow ?? null,
        profile: 'dispatcher', realm: 'internal', managers: { users: [], groups: [] }, invokers: { users: [human.email], groups: [] }, policy };
      const release: ManagementRelease = candidate.origin === 'github-release'
        ? { ...candidate.release, id: releaseId, operatorId: id, approved: true }
        : { id: releaseId, operatorId: id, repositoryId, sourceRevision: 1, sourceCommit: candidate.sourceCommit,
          manifestDigest: candidate.manifestDigest, bundleDigest: candidate.bundleDigest, interfaceVersion: 1, applicationVersion: 3, approved: true,
          coreVersion: manifest.coreVersion, intentVersion: manifest.intentVersion, requestedCapabilities: capabilities,
          tagName: `local-${candidate.bundleDigest.slice(0, 12)}`, assets: [],
          provenance: { origin: 'local-build', compilerCommit: candidate.compilerCommit } };
      if (manifest.artifact.sha256 !== release.bundleDigest || !release.provenance.compilerCommit
        || github && (typeof repositoryId !== 'number' || !release.githubReleaseId || release.applicationVersion !== 3
          || release.provenance.workflowId !== github.approvedWorkflow.id || release.provenance.workflowRef !== github.approvedWorkflow.ref)) {
        return { ok: false, reason: 'artifact-unapproved' };
      }
      // Removing a pin never deletes immutable package evidence. Reuse an exact verified build, including
      // a follow-up release originally stored for review, without resetting its submission identity.
      const retained = this.managementState(id, privateOwnerKey);
      if (retained && (retained.privateOwnerKey !== privateOwnerKey || !sameApplicationValue(packageSource(retained), packageSource(state)))) {
        return { ok: false, reason: 'revision-conflict' };
      }
      const proposalId = github ? `proposal-${packageHash(JSON.stringify([id, repositoryId, github.release.assets]))}` : releaseId;
      const existing = sql.exec<{ id: string; data: string; manifest: string }>(
        'SELECT id,data,manifest FROM operator_releases WHERE operator_id=? AND id IN (?,?)', id, releaseId, proposalId).toArray();
      if (existing.length) {
        const stored = existing[0];
        if (prior || existing.length !== 1 || stored.manifest !== manifestJson
          || !sameApplicationValue(JSON.parse(stored.data), { ...release, id: stored.id }) || !this.bundleMatches(release.bundleDigest)) {
          return { ok: false, reason: 'revision-conflict' };
        }
        release.id = stored.id;
      } else {
        sql.exec('INSERT INTO operator_releases VALUES(?,?,?,?)', release.id, id, JSON.stringify(release), manifestJson);
        this.storeBundle(release.bundleDigest, candidate.bundleBytes);
      }
      const fingerprint = packageFingerprint(state, release, manifestJson);
      const checked = sql.exec<{ fingerprint: string }>('SELECT fingerprint FROM operator_package_checks WHERE release_id=?', release.id).toArray()[0];
      if (checked && checked.fingerprint !== fingerprint) throw new ValidationError('Stored package mismatch');
      if (!checked) sql.exec('INSERT INTO operator_package_checks VALUES(?,?)', release.id, fingerprint);
      if (!prior && !sameApplicationValue(retained, state)) this.saveManagement(state, !retained);
      const value = prior ? { ...prior.installation, releaseId, enabled: false, revision: prior.installation.revision + 1 }
        : this.savePersonalPin(state, release, privateOwnerKey, name, policy);
      if (prior) this.saveInstallation(value);
      if (agent) this.saveAgentRequest({ ...agent, installationId: value.id, revision: value.revision, activityId: undefined,
        build: `${release.manifestDigest}.${release.bundleDigest}` });
      return { ok: true, value };
    });
  }

  /** Parent-only creation from an already approved Dispatcher release. No ACL, policy or owner input from a package. */
  async createPersonalInstallation(input: { human: VerifiedHumanAccessClaims; operatorId: string; releaseId: string;
    revision: number; controlsRevision: number; name?: string; publicationRevision?: number;
    replace?: { id: string; revision: number; reviewed: true; updateFrom?: { releaseId: string; publicationRevision: number } } }): Promise<OperatorRegistryResult<ManagementInstallation>> {
    const personalOwnerKey = await operatorOwnerKey(input.human);
    this.managementSchema();
    return this.ctx.storage.transactionSync(() => {
      const state = this.managementState(input.operatorId, undefined, input.publicationRevision !== undefined ? input.releaseId : undefined);
      const controls = this.managementControls();
      const rights = operatorRights(input.human, controls, operatorDeployment(this.env as Env) === 'onboarding');
      const catalog = input.publicationRevision !== undefined;
      if (!state || state.profile !== 'dispatcher' || !rights.use || !controls.capabilityLimits
        || !catalog && (!rights.createPrivate || !canInvokeOperator(input.human, state))) return { ok: false, reason: 'not-found' };
      const fence = this.managementFence(state, { operatorRevision: input.revision, controlsRevision: input.controlsRevision,
        expiresAt: input.human.expiresAt * 1000 });
      if (fence && !catalog) return fence;
      const sql = this.ctx.storage.sql;
      const row = sql.exec<{ data: string; manifest: string }>('SELECT data,manifest FROM operator_releases WHERE id=? AND operator_id=?',
        input.releaseId, state.id).toArray()[0];
      if (!row) return { ok: false, reason: 'not-found' };
      const release = JSON.parse(row.data) as ManagementRelease;
      if (catalog) {
        const publication = this.activePublication(state, release, row.manifest, controls);
        if (!publication || !inOperatorAudience(input.human, publication.audience)) return { ok: false, reason: 'not-found' };
        if (fence) return fence;
        if (publication.revision !== input.publicationRevision) return { ok: false, reason: 'revision-conflict' };
      }
      const name = catalog ? parsePinnedOperatorManifest(row.manifest, state.repositoryUrl).name : input.name?.trim();
      if (!name || name.length > 256) throw new ValidationError('Invalid installation name');
      if (!release.approved || release.applicationVersion !== 3 || release.sourceRevision !== state.sourceRevision
        || release.repositoryId !== state.repositoryId || sourceRestriction(catalog ? controls.capabilityLimits.curated : controls.capabilityLimits.private,
          release.requestedCapabilities, !!JSON.parse(row.manifest).application?.githubWriteRepositoriesPath)
        || !sql.exec('SELECT part FROM operator_bytes WHERE digest=? LIMIT 1', release.bundleDigest).toArray().length) {
        return { ok: false, reason: 'artifact-unapproved' };
      }
      const policy: ManagementPolicy = { capabilities: release.requestedCapabilities, resourceProfileId: null,
        sourceResponseBytes: effectiveSourceResponseBytes(state.policy), ...(state.policy.inference && { inference: state.policy.inference }) };
      if (!this.restrictivePolicy(policy, state.policy)) return { ok: false, reason: 'artifact-unapproved' };
      if (catalog) {
        const current = this.catalogPin(state.id, personalOwnerKey);
        if (input.replace) {
          if (!current || current.id !== input.replace.id || input.replace.reviewed !== true) return { ok: false, reason: 'not-found' };
          if (current.revision !== input.replace.revision || current.releaseId === release.id) return { ok: false, reason: 'revision-conflict' };
          const from = input.replace.updateFrom;
          if (from) {
            // Recompute within the same transaction. A withdrawn source, a new winner or a stale review cannot switch the pin.
            const offer = this.catalogUpdates(input.human, personalOwnerKey, controls, state.id).get(state.id);
            if (!offer || offer.id !== current.id || offer.update.releaseId !== release.id || offer.update.fromReleaseId !== from.releaseId
              || offer.update.fromPublicationRevision !== from.publicationRevision) return { ok: false, reason: 'revision-conflict' };
          }
          // Preserve only this owner's existing installation. Changed releases must pass setup and enablement again.
          const value = { ...current, policy, releaseId: release.id, approvedSourceRevision: state.sourceRevision,
            enabled: false, revision: current.revision + 1 };
          this.saveInstallation(value);
          return { ok: true, value };
        }
        if (current) return { ok: false, reason: 'already-exists' };
      }
      if (sql.exec(`SELECT id FROM operator_installations WHERE operator_id=? AND json_extract(data, '$.personalOwnerKey')=?
        AND lower(json_extract(data, '$.name'))=lower(?) LIMIT 1`, state.id, personalOwnerKey, name).toArray().length) {
        return { ok: false, reason: 'already-exists' };
      }
      return { ok: true, value: this.savePersonalPin(state, release, personalOwnerKey, name, policy, catalog) };
    });
  }

  async configurePersonalInstallation(id: string, human: VerifiedHumanAccessClaims, revision: number, configurationJson: string,
    authority: ManagementAuthority, agent?: AgentRequest): Promise<OperatorRegistryResult<ManagementInstallation>> {
    const ownerKey = await operatorOwnerKey(human);
    return this.ctx.storage.transactionSync(() => {
      const selected = this.managementSelection(id, ownerKey);
      if (!selected.ok) return selected;
      const { installation, operator, manifestJson } = selected.value;
      if (installation.personalOwnerKey !== ownerKey || !canInvokeOperator(human, operator)) return { ok: false, reason: 'not-found' };
      const fence = this.managementFence(operator, authority);
      if (fence) return fence;
      if (installation.revision !== revision) return { ok: false, reason: 'revision-conflict' };
      const normalized = this.managementConfiguration(configurationJson);
      const schema = JSON.parse(manifestJson).application?.configurationSchema;
      if (schema) validateDispatcherData(schema, JSON.parse(normalized), 'configuration');
      if (agent) {
        if (agent.installationId !== id || !this.agentFence(agent, ownerKey, 'configure')
          || !allowsSettings(agent.scope, JSON.parse(manifestJson), JSON.parse(normalized))) return { ok: false, reason: 'revision-conflict' };
        this.saveAgentRequest({ ...agent, revision: revision + 1 });
      }
      const value = { ...installation, configurationJson: normalized, enabled: false, revision: revision + 1 };
      this.saveInstallation(value);
      return { ok: true, value };
    });
  }

  /** Exact release selection is approval, not enablement. Configuration and old bytes remain untouched. */
  async promoteManagementInstallation(installationId: string, releaseId: string, expectedRevision: number, authority: ManagementAuthority): Promise<OperatorRegistryResult<ManagementInstallation>> {
    this.managementSchema();
    return this.ctx.storage.transactionSync(() => {
      const installation = this.managementInstallation(installationId);
      if (!installation) return { ok: false, reason: 'not-found' };
      const state = this.managementState(installation.operatorId);
      const fence = this.managementFence(state, authority);
      if (fence) return fence;
      if (installation.revision !== expectedRevision) return { ok: false, reason: 'revision-conflict' };
      if (!this.withinManagementCeiling(installation.policy)) throw new ValidationError('Installation exceeds management ceiling');
      const row = this.ctx.storage.sql.exec<{ data: string }>('SELECT data FROM operator_releases WHERE id=? AND operator_id=?', releaseId, installation.operatorId).toArray()[0];
      if (!row) return { ok: false, reason: 'not-found' };
      const release = JSON.parse(row.data) as ManagementRelease;
      if (state!.profile === 'dispatcher' && release.applicationVersion !== 3) return { ok: false, reason: 'artifact-unapproved' };
      if (!release.requestedCapabilities.every(capability => installation.policy.capabilities.includes(capability))
        || !release.requestedCapabilities.every(capability => this.managementControls().ceiling.capabilities.includes(capability))) {
        throw new ValidationError('Release capabilities exceed installation policy');
      }
      if (release.sourceRevision !== state!.sourceRevision || !this.ctx.storage.sql.exec('SELECT part FROM operator_bytes WHERE digest=? LIMIT 1', release.bundleDigest).toArray().length) return { ok: false, reason: 'artifact-unapproved' };
      this.ctx.storage.sql.exec('UPDATE operator_releases SET data=? WHERE id=?', JSON.stringify({ ...release, approved: true }), releaseId);
      const value = { ...installation, releaseId, revision: installation.revision + 1, enabled: false, approvedSourceRevision: state!.sourceRevision };
      this.saveInstallation(value);
      return { ok: true, value };
    });
  }

  /** Open exactly the promoted bytes. No network, runtime provisioning or new authority. */
  private async verifiedApplication(selection: ManagementExecutionSelection) {
    const { release, installation, operator } = selection;
    if (operator.profile !== 'dispatcher' || release.applicationVersion !== 3
      || !/^[a-f0-9]{40}$/.test(release.provenance.compilerCommit ?? '')
      || release.repositoryId !== operator.repositoryId || release.sourceRevision !== installation.approvedSourceRevision) {
      throw new ValidationError('Dispatcher release unavailable');
    }
    const manifest = parsePinnedOperatorManifest(selection.manifestJson, operator.repositoryUrl);
    validateDispatcherManifest(manifest);
    if (manifest.artifact.sha256 !== release.bundleDigest
      || JSON.stringify(manifest.requiredCapabilities) !== JSON.stringify(release.requestedCapabilities)) {
      throw new ValidationError('Dispatcher release mismatch');
    }
    const bytes = await this.getManagementBundle(release.bundleDigest);
    if (!bytes) throw new ValidationError('Dispatcher application unavailable');
    return parseDispatcherApplication(bytes, release.bundleDigest, release.sourceCommit);
  }

  async setManagementInstallationEnabled(installationId: string, enabled: boolean, expectedRevision: number,
    authority: ManagementAuthority, ownerKey?: string, agent?: AgentRequest): Promise<OperatorRegistryResult<ManagementInstallation>> {
    this.managementSchema();
    const before = this.managementInstallation(installationId, ownerKey);
    if (!before || before.personalOwnerKey !== ownerKey) return { ok: false, reason: 'not-found' };
    let verified: ManagementExecutionSelection | undefined;
    if (enabled && this.managementState(before.operatorId, ownerKey, before.releaseId ?? undefined)?.profile === 'dispatcher') {
      if (before.revision !== expectedRevision) return { ok: false, reason: 'revision-conflict' };
      const selected = this.managementSelection(installationId, ownerKey);
      if (!selected.ok) return selected;
      const fence = this.managementFence(selected.value.operator, authority);
      if (fence) return fence;
      verified = selected.value;
      try { await this.verifiedApplication(verified); }
      catch (error) {
        if (error instanceof ValidationError) return { ok: false, reason: 'artifact-unapproved' };
        throw error;
      }
      const schema = JSON.parse(verified.manifestJson).application.configurationSchema;
      if (schema) validateDispatcherData(schema, JSON.parse(before.configurationJson), 'configuration');
    }
    return this.ctx.storage.transactionSync(() => {
      const installation = this.managementInstallation(installationId, ownerKey);
      if (!installation || installation.personalOwnerKey !== ownerKey) return { ok: false, reason: 'not-found' };
      const state = this.managementState(installation.operatorId, ownerKey, installation.releaseId ?? undefined);
      const current = installation.catalog ? this.managementSelection(installationId, ownerKey) : undefined;
      if (current && !current.ok) return current;
      const fence = this.managementFence(current?.value.operator ?? state, authority);
      if (fence) return fence;
      if (installation.revision !== expectedRevision) return { ok: false, reason: 'revision-conflict' };
      if (enabled) {
        if (!this.restrictivePolicy(installation.policy, state!.policy)) throw new ValidationError('Installation exceeds operator policy');
        const selected = this.managementSelection(installationId, ownerKey);
        if (!selected.ok) return selected;
        if (state!.profile === 'dispatcher' && (!verified || !sameApplicationValue(verified, selected.value))) {
          return { ok: false, reason: 'revision-conflict' };
        }
        const { release, sourceLimits, manifestJson } = selected.value;
        if ((sourceLimits || state!.profile === 'dispatcher') && sourceRestriction(sourceLimits, release.requestedCapabilities,
          !!JSON.parse(manifestJson).application?.githubWriteRepositoriesPath)) throw new ValidationError('Release exceeds source limits');
        if (!release.requestedCapabilities.every(capability => installation.policy.capabilities.includes(capability))
          || !release.requestedCapabilities.every(capability => this.managementControls().ceiling.capabilities.includes(capability))) {
          throw new ValidationError('Release capabilities exceed installation policy');
        }
        if (!this.ctx.storage.sql.exec('SELECT part FROM operator_bytes WHERE digest=? LIMIT 1', release.bundleDigest).toArray().length) {
          return { ok: false, reason: 'artifact-unapproved' };
        }
      }
      if (agent) {
        if (!enabled || !verified || !ownerKey || agent.installationId !== installationId || !this.agentFence(agent, ownerKey, 'enable')
          || !allowsSettings(agent.scope, JSON.parse(verified.manifestJson), JSON.parse(installation.configurationJson))) {
          return { ok: false, reason: 'revision-conflict' };
        }
        this.saveAgentRequest({ ...agent, revision: installation.revision + 1 });
      }
      const value = { ...installation, revision: installation.revision + 1, enabled };
      this.saveInstallation(value);
      return { ok: true, value };
    });
  }

  async configureManagementInstallation(installationId: string, input: { policy: ManagementPolicy; configurationJson: string; revision: number; piReasoningOverride?: PiReasoningLevel }, authority: ManagementAuthority): Promise<OperatorRegistryResult<ManagementInstallation>> {
    this.managementSchema();
    return this.ctx.storage.transactionSync(() => {
      const installation = this.managementInstallation(installationId);
      if (!installation) return { ok: false, reason: 'not-found' };
      const state = this.managementState(installation.operatorId);
      const fence = this.managementFence(state, authority);
      if (fence) return fence;
      if (installation.revision !== input.revision) return { ok: false, reason: 'revision-conflict' };
      const { policy } = input;
      if (!this.restrictivePolicy(policy, state!.policy)) throw new ValidationError('Installation exceeds operator policy');
      if (input.piReasoningOverride !== undefined && (state!.profile === 'dispatcher' || !isPiReasoningLevel(input.piReasoningOverride))) throw new ValidationError('Invalid Pi reasoning override');
      const { piReasoningOverride: _previous, ...inherited } = installation;
      const value: ManagementInstallation = { ...inherited, ...(input.piReasoningOverride !== undefined && { piReasoningOverride: input.piReasoningOverride }), policy, configurationJson: this.managementConfiguration(input.configurationJson), revision: installation.revision + 1, enabled: false };
      this.saveInstallation(value);
      return { ok: true, value };
    });
  }

  async setManagementCapabilities(operatorId: string, capabilities: string[], authority: ManagementAuthority, sourceResponseBytes?: number, inferenceRequestBytes?: number, operationLimit?: number, loggingEnabled?: boolean, submissionAttemptLimit?: number, capacityPolicy: DispatcherCapacityPolicy = {}, inference?: OperatorPolicy['inference']): Promise<OperatorRegistryResult<ManagementOperatorProjection>> {
    this.managementSchema();
    return this.ctx.storage.transactionSync(() => {
      const state = this.managementState(operatorId);
      const fence = this.managementFence(state, authority);
      if (fence) return fence;
      if (inferenceRequestBytes !== undefined && (state!.profile !== 'dispatcher'
        || !Number.isSafeInteger(inferenceRequestBytes) || inferenceRequestBytes < 1)) {
        throw new ValidationError('Invalid operator inference request byte limit');
      }
      if (operationLimit !== undefined && (state!.profile !== 'dispatcher'
        || !Number.isSafeInteger(operationLimit) || operationLimit < 1)) {
        throw new ValidationError('Invalid Dispatcher operation limit');
      }
      if (submissionAttemptLimit !== undefined && (state!.profile !== 'dispatcher'
        || !Number.isSafeInteger(submissionAttemptLimit) || submissionAttemptLimit < 1)) {
        throw new ValidationError('Invalid Dispatcher submission attempt limit');
      }
      if (loggingEnabled !== undefined && typeof loggingEnabled !== 'boolean') throw new ValidationError('Invalid operator logging setting');
      if ((Object.keys(capacityPolicy).length > 0 && state!.profile !== 'dispatcher')
        || !dispatcherCapacityPolicySchema.safeParse(capacityPolicy).success
        || !validDispatcherCapacities({ ...pickDispatcherCapacities(state!.policy), ...capacityPolicy })) {
        throw new ValidationError('Invalid Dispatcher capacity limits');
      }
      const policy = { ...state!.policy, ...capacityPolicy, capabilities,
        ...(inference === undefined ? {} : { inference }),
        ...(sourceResponseBytes === undefined ? {} : { sourceResponseBytes }),
        ...(inferenceRequestBytes === undefined ? {} : { inferenceRequestBytes }),
        ...(operationLimit === undefined ? {} : { operationLimit }),
        ...(submissionAttemptLimit === undefined ? {} : { submissionAttemptLimit }),
        ...(loggingEnabled === undefined ? {} : { loggingEnabled }) };
      if (!this.withinManagementCeiling(policy)) throw new ValidationError('Operator capabilities exceed management ceiling');
      const limits = dispatcherCapacities(policy), storedLimits = dispatcherCapacities(state!.policy);
      if (capabilities.length === state!.policy.capabilities.length
        && capabilities.every(value => state!.policy.capabilities.includes(value))
        && effectiveSourceResponseBytes(policy) === effectiveSourceResponseBytes(state!.policy)
        && effectiveInferenceRequestBytes(policy) === effectiveInferenceRequestBytes(state!.policy)
        && effectiveOperationLimit(policy) === effectiveOperationLimit(state!.policy)
        && effectiveSubmissionAttemptLimit(policy) === effectiveSubmissionAttemptLimit(state!.policy)
        && dispatcherCapacityKeys.every(key => limits[key] === storedLimits[key])
        && JSON.stringify(policy.inference) === JSON.stringify(state!.policy.inference)
        && (policy.loggingEnabled ?? true) === (state!.policy.loggingEnabled ?? true)) return { ok: true, value: this.saveManagement(state!) };
      const rows = this.ctx.storage.sql.exec<{ data: string }>('SELECT data FROM operator_installations WHERE operator_id=? AND enabled=1', operatorId).toArray();
      for (const row of rows) {
        const installation = this.parseManagementInstallation(row.data);
        this.saveInstallation({ ...installation, revision: installation.revision + 1, enabled: false });
      }
      return { ok: true, value: this.saveManagement({ ...state!, revision: state!.revision + 1, policy }) };
    });
  }

  async setManagementGrants(operatorId: string, managers: ManagementGrant, invokers: ManagementGrant, authority: ManagementAuthority): Promise<OperatorRegistryResult<ManagementOperatorProjection>> {
    this.managementSchema();
    return this.ctx.storage.transactionSync(() => {
      const state = this.managementState(operatorId);
      const fence = this.managementFence(state, authority);
      if (fence) return fence;
      return { ok: true, value: this.saveManagement({ ...state!, revision: state!.revision + 1, managers, invokers }) };
    });
  }

  /** A source/trust edit disables future starts, invalidates approval, and retains every old pin. */
  async setManagementSource(operatorId: string, input: { repositoryUrl: string; repositoryId: number; githubPat: string; approvedWorkflow: { id: number; ref: string } }, authority: ManagementAuthority): Promise<OperatorRegistryResult<ManagementOperatorProjection>> {
    const githubPatCiphertext = await sealOperatorSecret(input.githubPat, this.env, { purpose: 'connection', recordId: operatorId });
    this.managementSchema();
    return this.ctx.storage.transactionSync(() => {
      const state = this.managementState(operatorId);
      const fence = this.managementFence(state, authority);
      if (fence) return fence;
      const rows = this.ctx.storage.sql.exec<{ data: string }>('SELECT data FROM operator_installations WHERE operator_id=?', operatorId).toArray();
      for (const row of rows) {
        const installation = this.parseManagementInstallation(row.data);
        this.saveInstallation({ ...installation, enabled: false, revision: installation.revision + 1, approvedSourceRevision: null });
      }
      return { ok: true, value: this.saveManagement({ ...state!, repositoryUrl: input.repositoryUrl, repositoryId: input.repositoryId,
        githubPatCiphertext, approvedWorkflow: input.approvedWorkflow, revision: state!.revision + 1, sourceRevision: state!.sourceRevision + 1 }) };
    });
  }

  /** Parent runtime integration: immutable credential-free snapshot. Caller owns current invoker authorization. */
  async resolveManagementExecution(installationId: string, ownerKey?: string): Promise<OperatorRegistryResult<ManagementExecutionSelection>> {
    return this.managementExecution(installationId, ownerKey);
  }

  /** Read-only pinned configuration support; never an execution-admission check. */
  async resolveManagementConfiguration(installationId: string, ownerKey?: string): Promise<OperatorRegistryResult<ManagementExecutionSelection>> {
    return this.managementSelection(installationId, ownerKey);
  }

  private managementExecution(installationId: string, ownerKey?: string): OperatorRegistryResult<ManagementExecutionSelection> {
    return this.managementSelection(installationId, ownerKey, true);
  }

  private managementSelection(installationId: string, ownerKey?: string, requireEnabled = false): OperatorRegistryResult<ManagementExecutionSelection> {
    const installation = this.managementInstallation(installationId, ownerKey);
    if (!installation) return { ok: false, reason: 'not-found' };
    if (requireEnabled && !installation.enabled) return { ok: false, reason: 'disabled' };
    const state = this.managementState(installation.operatorId, ownerKey, installation.releaseId ?? undefined);
    if (!state) return { ok: false, reason: 'disabled' };
    if (installation.personalOwnerKey && state.profile !== 'dispatcher') return { ok: false, reason: 'not-found' };
    const row = this.ctx.storage.sql.exec<{ data: string; manifest: string }>('SELECT data,manifest FROM operator_releases WHERE id=? AND operator_id=?', installation.releaseId ?? '', installation.operatorId).toArray()[0];
    if (!row || installation.approvedSourceRevision !== state.sourceRevision || !this.restrictivePolicy(installation.policy, state.policy)) return { ok: false, reason: 'artifact-unapproved' };
    const release = JSON.parse(row.data) as ManagementRelease;
    if (!release.approved || state.profile === 'dispatcher' && release.applicationVersion !== 3) {
      return { ok: false, reason: 'artifact-unapproved' };
    }
    const controls = this.managementControls();
    if (state.catalogOnly && !installation.catalog) return { ok: false, reason: 'not-found' };
    if (typeof state.repositoryId === 'string' && (!installation.personalOwnerKey || !state.catalogOnly && state.privateOwnerKey !== installation.personalOwnerKey
      || !controls.localCompilerCommit || controls.localCompilerCommit !== release.provenance.compilerCommit
      || release.repositoryId !== state.repositoryId || !('origin' in release.provenance) || release.provenance.origin !== 'local-build')) {
      return { ok: false, reason: 'artifact-unapproved' };
    }
    // Only registry-owned bindings determine trust. A submitted realm, name or configuration never does.
    const publication = installation.catalog ? this.activePublication(state, release, row.manifest, controls) : null;
    if (installation.catalog && (!installation.personalOwnerKey || !publication)) return { ok: false, reason: 'disabled' };
    const sourceLimits = installation.personalOwnerKey && !publication ? controls.capabilityLimits?.private : controls.capabilityLimits?.curated;
    if (installation.personalOwnerKey && (!sourceLimits || !controls.permissions)) return { ok: false, reason: 'not-found' };
    if (requireEnabled && (sourceLimits || state.profile === 'dispatcher') && sourceRestriction(sourceLimits, release.requestedCapabilities,
      !!JSON.parse(row.manifest).application?.githubWriteRepositoriesPath)) return { ok: false, reason: 'disabled' };
    const operator = managementProjection(state, true);
    if (publication) {
      // Both counters only increase for this pin. Fence stale admissions without invalidating central schedules.
      operator.revision += publication.revision;
      operator.catalogAudience = publication.audience;
    }
    if (controls.permissions) {
      operator.useAudience = controls.permissions.use;
      operator.scheduleAudience = controls.permissions.schedule;
    } else if (installation.personalOwnerKey || operatorDeployment(this.env as Env) === 'onboarding') {
      operator.useAudience = { mode: 'nobody', users: [], groups: [] };
    }
    return { ok: true, value: { installation, operator, release, manifestJson: row.manifest,
      ...(publication && !state.catalogOnly && controls.permissions && release.requestedCapabilities.includes('catalog-review')
        && { reviewManagers: controls.permissions.manageShared }),
      ...(sourceLimits && { sourceLimits }), controlsRevision: controls.revision } };
  }

  /** Parent authorizes the invoker before this call. One local transaction orders disable/grant edits against admission. */
  async admitManagement(request: ManagementAdmissionRequest, ownerKey?: string): Promise<OperatorRegistryResult<ManagementAdmissionReceipt>> {
    this.managementSchema();
    return this.ctx.storage.transactionSync(() => {
      if (!Number.isFinite(request.deadline) || request.deadline <= Date.now()) return { ok: false, reason: 'authority-expired' };
      const row = this.ctx.storage.sql.exec<{ data: string }>('SELECT data FROM operator_admissions WHERE activity_id=?', request.activityId).toArray()[0];
      if (row) {
        const receipt = JSON.parse(row.data) as ManagementAdmissionReceipt;
        if (!installationVisibleTo(receipt.selection.installation, ownerKey)) return { ok: false, reason: 'not-found' };
        if (receipt.installationId !== request.installationId || receipt.intentDigest !== request.intentDigest
          || receipt.expectedInstallationRevision !== request.expectedInstallationRevision || receipt.expectedOperatorRevision !== request.expectedOperatorRevision
          || receipt.expectedControlsRevision !== request.expectedControlsRevision || receipt.deadline !== request.deadline) return { ok: false, reason: 'activity-conflict' };
        return { ok: true, value: receipt };
      }
      const selected = this.managementExecution(request.installationId, ownerKey);
      if (!selected.ok) return selected;
      if (selected.value.installation.revision !== request.expectedInstallationRevision || selected.value.operator.revision !== request.expectedOperatorRevision
        || selected.value.controlsRevision !== request.expectedControlsRevision) return { ok: false, reason: 'revision-conflict' };
      const receipt: ManagementAdmissionReceipt = { ...request, admittedAt: Date.now(), selection: selected.value };
      this.ctx.storage.sql.exec('INSERT INTO operator_admissions VALUES(?,?)', request.activityId, JSON.stringify(receipt));
      return { ok: true, value: receipt };
    });
  }

  /** Reconciliation is read-only and grants no new human authority. */
  async getManagementAdmission(activityId: string, ownerKey?: string): Promise<ManagementAdmissionReceipt | null> {
    const receipt = this.#admissionReceipt(activityId);
    return receipt && installationVisibleTo(receipt.selection.installation, ownerKey) ? receipt : null;
  }

  /** Only scoped coordination proof may inspect another installation's original ledger. */
  #admissionReceipt(activityId: string): ManagementAdmissionReceipt | null {
    this.managementSchema();
    const row = this.ctx.storage.sql.exec<{ data: string }>('SELECT data FROM operator_admissions WHERE activity_id=?', activityId).toArray()[0];
    return row ? JSON.parse(row.data) as ManagementAdmissionReceipt : null;
  }

  /** Current local management/ledger proof. No callback to the waiting Activity. */
  private applicationStateCurrent(binding: RuntimeApplicationStateBinding): boolean {
    if (binding.principal !== 'operator' || binding.sourceId !== String(binding.sourceRepositoryId)
      || !Number.isSafeInteger(binding.generation) || binding.generation < 1
      || !binding.deliveryToken || binding.deadline <= Date.now()
      || binding.human.expiresAt * 1000 < binding.deadline) return false;
    const selected = this.managementExecution(binding.installationId, binding.ownerKey);
    if (!selected.ok) return false;
    const { installation, operator, release, controlsRevision, manifestJson } = selected.value;
    if (binding.delegation && installation.personalOwnerKey !== undefined && (!selected.value.sourceLimits?.automatic
      || !operator.scheduleAudience || !inOperatorAudience(binding.human, operator.scheduleAudience))) return false;
    if (!hasApplicationWorkflow(manifestJson) || operator.id !== binding.operatorId
      || operator.repositoryId !== binding.sourceRepositoryId || operator.revision !== binding.operatorRevision
      || installation.revision !== binding.installationRevision || release.id !== binding.releaseId
      || release.bundleDigest !== binding.bundleDigest || controlsRevision !== binding.controlsRevision
      || !canInvokeOperator(binding.human, operator)) return false;
    const row = this.ctx.storage.sql.exec<{ data: string }>('SELECT data FROM operator_admissions WHERE activity_id=?', binding.activityId).toArray()[0];
    if (!row) return false;
    const original = JSON.parse(row.data) as ManagementAdmissionReceipt;
    return original.installationId === binding.installationId && original.intentDigest === binding.intentDigest
      && original.selection.installation.personalOwnerKey === installation.personalOwnerKey
      && original.deadline === binding.deadline
      && original.expectedInstallationRevision === binding.installationRevision
      && original.expectedOperatorRevision === binding.operatorRevision
      && original.expectedControlsRevision === binding.controlsRevision;
  }

  private coordinationScope(selection: ManagementExecutionSelection): ApplicationCoordinationScope | undefined {
    const manifest = JSON.parse(selection.manifestJson);
    const repositories = applicationWriteRepositories(manifest.application, JSON.parse(selection.installation.configurationJson)).sort();
    return repositories.length ? { operatorId: selection.operator.id, repositories } : undefined;
  }

  private coordinationInspection(storage: Pick<DurableObjectStorage, 'get'>, key: string,
    sourceId: string, ownerKey: string, scope: ApplicationCoordinationScope | undefined, installationId: string) {
    return inspectRecoveryRecord(storage, key, sourceId, ownerKey, raw => {
      if (!scope || !Object.hasOwn(raw, 'coordination') || !sameCoordinationScope(raw.coordinationScope, scope)) return undefined;
      const installation = this.managementInstallation(raw.installationId, raw.ownerKey);
      const operator = installation && this.managementState(installation.operatorId, raw.ownerKey, installation.releaseId ?? undefined);
      if (!operator || operator.id !== scope.operatorId || String(operator.repositoryId) !== sourceId) return undefined;
      return raw.coordination;
    }, installationId);
  }

  private async stateDelegationCurrent(binding: RuntimeApplicationStateBinding, installation: ManagementInstallation): Promise<boolean> {
    if (!binding.delegation) return true;
    if (installation.personalOwnerKey !== undefined) {
      return installation.personalOwnerKey === binding.ownerKey && activePersonalAccount(this.env as Env, binding.human.email);
    }
    const raw = await (this.env as Env).KV.get(`user:${binding.human.email.trim().toLowerCase()}`);
    return !!raw && JSON.parse(raw)?.role === 'admin';
  }

  private async applyCoordinationExecution(binding: RuntimeApplicationStateBinding,
    request: Extract<ApplicationExecutionRequest, { operation: 'read-coordination' | 'release-coordination' }>): Promise<unknown> {
    try {
      z.strictObject({ operation: z.enum(['read-coordination', 'release-coordination']),
        key: z.string().min(1).refine(key => new TextEncoder().encode(key).byteLength <= 1024),
        version: z.string().regex(/^[a-f0-9]{64}$/) }).parse(request);
      const selected = this.managementSelection(binding.installationId, binding.ownerKey);
      const scope = selected.ok ? this.coordinationScope(selected.value) : undefined;
      if (!scope || !this.applicationStateCurrent(binding) || binding.ownerKey !== await operatorOwnerKey(binding.human)) {
        return { status: 'unavailable' };
      }
      if (!selected.ok || !await this.stateDelegationCurrent(binding, selected.value.installation)) return { status: 'unavailable' };
      const inspect = async (storage: Pick<DurableObjectStorage, 'get'>) => {
        // Same live authorization and owner Activity fence as ordinary state.
        if (!this.applicationStateCurrent(binding) || binding.ownerKey !== await operatorOwnerKey(binding.human)) return null;
        const current = this.managementSelection(binding.installationId, binding.ownerKey);
        if (!current.ok || !sameCoordinationScope(this.coordinationScope(current.value), scope)) return null;
        const summary = await storage.get<OperatorBrowserSummary>(`owner-activity:${binding.ownerKey}:${binding.activityId}`);
        if (!summary || summary.operatorId !== binding.operatorId || !['queued', 'running'].includes(summary.executionStatus)) return null;
        return this.coordinationInspection(storage, request.key, binding.sourceId, binding.ownerKey, scope, binding.installationId);
      };
      const item = await inspect(this.ctx.storage);
      if (!item || !item.raw || item.record.coordination === undefined) return { status: 'unavailable' };
      if (item.record.version !== request.version || item.raw?.recovery?.phase === 'vacant') return { status: 'conflict' };
      const original = item.raw;
      const ledger = this.#admissionReceipt(original.activityId);
      if (!ledger) return { status: 'held', reason: 'ledger-unavailable' };
      const { operator } = ledger.selection;
      if (operator.id !== binding.operatorId || operator.repositoryId !== binding.sourceRepositoryId
        || ledger.activityId !== original.activityId || ledger.installationId !== original.installationId) return { status: 'unavailable' };
      const authority: ApplicationCoordinationAuthority = { version: 1, current: binding,
        original: { activityId: original.activityId, installationId: original.installationId, operatorId: operator.id,
          sourceRepositoryId: operator.repositoryId, ownerKey: original.ownerKey,
          pins: { operatorRevision: ledger.expectedOperatorRevision,
            installationRevision: ledger.expectedInstallationRevision, controlsRevision: ledger.expectedControlsRevision,
            releaseId: ledger.selection.release.id, bundleDigest: ledger.selection.release.bundleDigest },
          ...(item.raw?.originDelivery ? { delivery: item.raw.originDelivery, generation: item.raw.generation } : {}) },
        ledger: { ok: true, receipt: ledger } };
      const activity: {
        readRecoveryFacts(request: RecoveryFactsRequest): Promise<RecoveryFacts>;
        readApplicationCoordinationFacts(authority: ApplicationCoordinationAuthority): Promise<ApplicationCoordinationFacts>;
      } | undefined = (this.env as Env).OPERATOR_ACTIVITY?.getByName(original.activityId);
      if (!activity) return { status: 'unavailable' };
      const facts = async (): Promise<{ safe: ApplicationCoordinationFacts; digest?: string }> => {
        if (item.raw?.originDelivery) {
          const response = await activity.readApplicationCoordinationFacts(authority);
          const safe: ApplicationCoordinationFacts = response.status === 'safe'
            && ['completed', 'failed', 'never-started'].includes(response.outcome)
            && response.fenced === true && response.noExternalWrites === true
            && Number.isSafeInteger(response.terminalAt) && response.terminalAt > 0 && response.terminalAt <= Date.now()
            ? { status: 'safe', outcome: response.outcome, terminalAt: response.terminalAt, fenced: true, noExternalWrites: true }
            : response.status === 'held' ? { status: 'held', reason: response.reason } : { status: 'unavailable' };
          if (safe.status !== 'unavailable') return { safe,
            digest: await recoveryDigest(JSON.stringify(safe)) };
        }
        const proof = await activity.readRecoveryFacts({ human: binding.human, deadline: binding.deadline,
          original: authority.original, ledger: authority.ledger });
        if (!proof.resettable) return { safe: { status: 'held', reason: proof.reason } };
        // A fenced no-write UNKNOWN attempt needs explicit abandonment, not an
        // automatic retry based on an invented failed settlement.
        if (proof.reason !== 'never-started') return { safe: { status: 'held', reason: 'explicit-recovery-required' } };
        const terminalAt = proof.origin.terminalAt;
        if (!Number.isSafeInteger(terminalAt) || terminalAt! <= 0 || terminalAt! > Date.now()) {
          return { safe: { status: 'held', reason: 'closure-time-unavailable' } };
        }
        return { safe: { status: 'safe', outcome: 'never-started',
          terminalAt: terminalAt!, fenced: true, noExternalWrites: true }, digest: proof.proofDigest };
      };
      const proof = await facts();
      const current = await inspect(this.ctx.storage);
      if (!current || current.record.version !== request.version) return { status: 'conflict' };
      if (request.operation === 'read-coordination' || proof.safe.status !== 'safe') return proof.safe;
      const fresh = await facts();
      if (fresh.safe.status !== 'safe' || fresh.digest !== proof.digest) return { status: 'held', reason: 'facts-changed' };
      return await this.ctx.storage.transaction(async tx => {
        const latest = await inspect(tx);
        if (!latest || latest.record.version !== request.version) return { status: 'conflict' };
        const row = this.ctx.storage.sql.exec<{ data: string }>('SELECT data FROM operator_admissions WHERE activity_id=?', original.activityId).toArray()[0];
        if (JSON.stringify(row ? JSON.parse(row.data) : null) !== JSON.stringify(ledger)) return { status: 'conflict' };
        const { version } = await releaseApplicationState(tx, latest, { sourceId: binding.sourceId, actorHash: binding.ownerKey,
          requestId: crypto.randomUUID(), proofDigest: fresh.digest!, value: null, scope });
        if (!this.applicationStateCurrent(binding)) throw new Error('Authority changed');
        return { key: request.key, status: 'vacant', version };
      });
    } catch { return { status: 'unavailable' }; }
  }

  /** Keep recursive JSON opaque on the RPC surface; the owning adapter validates
   * actual data before any mutation. This is not a new storage or authority port. */
  async applyApplicationState(binding: RuntimeApplicationStateBinding, request: unknown): Promise<unknown> {
    return this.#applyApplicationState(binding, request as ApplicationStateRequest);
  }

  async #applyApplicationState(binding: RuntimeApplicationStateBinding, request: ApplicationStateRequest) {
    try {
      this.managementSchema();
      if (binding.ownerKey !== await operatorOwnerKey(binding.human) || !this.applicationStateCurrent(binding)) {
        throw new ApplicationStateError('denied');
      }
      const selected = this.managementSelection(binding.installationId, binding.ownerKey);
      if (!selected.ok) throw new ApplicationStateError('denied');
      const coordinationScope = this.coordinationScope(selected.value);
      const base: ApplicationStateBinding = { sourceId: binding.sourceId, installationId: binding.installationId,
        ownerKey: binding.ownerKey, activityId: binding.activityId, generation: binding.generation, deadline: binding.deadline,
        ...(coordinationScope ? { coordinationScope } : {}),
        ...(binding.originDelivery ? { originDelivery: binding.originDelivery } : {}) };
      const store = new ApplicationStateStore(this.ctx.storage, base, {
        authorize: async () => {
          if (binding.ownerKey !== await operatorOwnerKey(binding.human) || !this.applicationStateCurrent(binding)) return false;
          return this.stateDelegationCurrent(binding, selected.value.installation);
        },
        validateSnapshot: async tx => {
          if (!this.applicationStateCurrent(binding)) return false;
          const selected = this.managementSelection(binding.installationId, binding.ownerKey);
          if (!selected.ok || JSON.stringify(this.coordinationScope(selected.value)) !== JSON.stringify(coordinationScope)) return false;
          const summary = await tx.get<OperatorBrowserSummary>(`owner-activity:${binding.ownerKey}:${binding.activityId}`);
          return !!summary && summary.operatorId === binding.operatorId
            && ['queued', 'running'].includes(summary.executionStatus);
        },
      }, selected.value.installation.personalOwnerKey !== undefined);
      return request.operation === 'read' ? { entries: await store.read(request.keys) }
        : await store.compareExchange({ expected: request.expected, writes: request.writes });
    } catch (error) {
      const failure = error instanceof ApplicationStateError ? error : new ApplicationStateError('unavailable');
      return { error: { status: failure.status, code: `application-state-${failure.code}` } };
    }
  }

  /** Human-only recovery; no admission, scheduling, cancellation or SDK runtime calls. */
  async recoverApplication(input: { installationId: string; revision: number; human: VerifiedHumanAccessClaims;
    authority: ManagementAuthority; platformAdmin: boolean;
    operation: 'preview' | 'reset'; after?: string; scopeCursor?: string;
    requestId?: string; entries?: Array<{ key: string; version: string }> }): Promise<unknown> {
    this.managementSchema();
    const conflict = (): never => { throw new AppError('CONFLICT', 409, 'Application recovery conflict'); };
    const denied = (): never => { throw new AppError('NOT_FOUND', 404, 'Operator not found'); };
    const human = structuredClone(input.human);
    const ownerKey = await operatorOwnerKey(human);
    const selected = this.managementSelection(input.installationId);
    if (!selected.ok) return conflict();
    const selection = selected.value;
    const manifest = parsePinnedOperatorManifest(selection.manifestJson, selection.operator.repositoryUrl);
    const descriptor = manifest.application?.recovery;
    if (!descriptor) return conflict();
    const currentLocal = (requireRevision = true) => {
      const latest = this.managementSelection(input.installationId);
      if (!latest.ok) return denied();
      if (Date.now() >= input.authority.expiresAt || human.expiresAt * 1000 <= Date.now()) denied();
      const controls = this.managementControls();
      if (!input.platformAdmin && !canManageOperator(human, latest.value.operator, controls.permissions?.manageShared ?? controls.managers)) denied();
      if (requireRevision && latest.value.installation.revision !== input.revision
        || latest.value.operator.revision !== input.authority.operatorRevision
        || latest.value.controlsRevision !== input.authority.controlsRevision
        || JSON.stringify(latest.value) !== JSON.stringify(selection)) conflict();
    };
    const current = async (requireRevision = true) => {
      currentLocal(requireRevision);
      if (input.platformAdmin) {
        const raw = await (this.env as Env).KV.get(`user:${human.email.trim().toLowerCase()}`);
        if (!raw || JSON.parse(raw).role !== 'admin') denied();
      }
      currentLocal(requireRevision);
    };
    // Inspecting an already-applied request requires current authority, but may
    // return its original result after an installation revision has changed.
    await current(false);
    const sourceId = String(selection.operator.repositoryId);
    const prefix = await applicationRecoveryPrefix(sourceId);
    const requestId = input.operation === 'reset' ? z.string().uuid().parse(input.requestId) : crypto.randomUUID();
    const entries = input.operation === 'reset' ? recoveryEntries.parse(input.entries) : [];
    const requestDigest = await recoveryDigest(JSON.stringify({ installationId: input.installationId,
      revision: input.revision, entries, scopeCursor: input.scopeCursor }));
    const requestKey = `${prefix}request:${await recoveryDigest(JSON.stringify([ownerKey, requestId]))}`;
    type Result = { requestId: string; reset: number; skipped: Array<{ key: string; reason: string }> };
    const replay = async (storage: Pick<DurableObjectStorage, 'get'>) => {
      const previous = await storage.get<{ digest: string; result: Result }>(requestKey);
      if (previous && previous.digest !== requestDigest) conflict();
      return previous?.result;
    };
    if (input.operation === 'reset') {
      const previous = await replay(this.ctx.storage);
      if (previous) return previous;
    }
    await current();
    const application = await this.verifiedApplication(selection);
    await current();
    const coordinationScope = this.coordinationScope(selection);
    const inspect = (storage: Pick<DurableObjectStorage, 'get'>, key: string) =>
      this.coordinationInspection(storage, key, sourceId, ownerKey, coordinationScope, input.installationId);
    const originalLedgers = new Map<string, string>();
    const facts = async (item: RecoveryInspection): Promise<RecoveryFacts> => {
      if (!item.raw || item.record.status !== 'owned') return { resettable: false, reason: item.record.reason };
      const original = item.raw;
      const ledger = this.#admissionReceipt(original.activityId);
      if (!ledger) return { resettable: false, reason: 'ledger-unavailable' };
      originalLedgers.set(original.activityId, JSON.stringify(ledger));
      const { operator } = ledger.selection;
      if (String(operator.repositoryId) !== sourceId || operator.id !== selection.operator.id
        || ledger.activityId !== original.activityId || ledger.installationId !== original.installationId) {
        return { resettable: false, reason: 'source-mismatch' };
      }
      const authority: RecoveryFactsRequest = { human, deadline: Math.min(human.expiresAt * 1000, input.authority.expiresAt),
        original: { activityId: original.activityId, installationId: original.installationId, operatorId: operator.id,
          sourceRepositoryId: operator.repositoryId, ownerKey: original.ownerKey,
          pins: { operatorRevision: ledger.expectedOperatorRevision, installationRevision: ledger.expectedInstallationRevision,
            controlsRevision: ledger.expectedControlsRevision, releaseId: ledger.selection.release.id,
            bundleDigest: ledger.selection.release.bundleDigest },
          ...(item.raw?.originDelivery ? { delivery: item.raw.originDelivery, generation: item.raw.generation } : {}) },
        ledger: { ok: true, receipt: ledger } };
      const namespace = (this.env as Env).OPERATOR_ACTIVITY;
      if (!namespace) return { resettable: false, reason: 'facts-unavailable' };
      const activity = namespace.getByName(original.activityId);
      return activity.readRecoveryFacts(authority);
    };
    const ownedCandidates = async (keys: string[]) => {
      const owned: RecoveryInspection[] = [];
      for (const key of keys) {
        if (!key.startsWith(descriptor.prefix)) continue;
        const item = await inspect(this.ctx.storage, key);
        if (item.record.status === 'owned') owned.push(item);
      }
      return owned;
    };
    const selectScope = async (owned: RecoveryInspection[]) => {
      if (!owned.length) return undefined;
      const response = await callApplicationRecovery(this.env as Env, application, 'scope', JSON.parse(selection.installation.configurationJson),
        owned.map(item => item.record), requestId, current);
      if (!response.scope) return undefined;
      const scope = response.scope;
      const anchor = owned.find(item => item.record.key === scope.anchorKey);
      if (!scope.prefix.startsWith(descriptor.prefix) || scope.prefix.length <= descriptor.prefix.length
        || !scope.anchorKey.startsWith(scope.prefix) || !anchor) return conflict();
      return { scope, anchor: { key: anchor.record.key, version: anchor.record.version } };
    };
    const progress = parseRecoveryCursor(input.operation === 'preview' ? input.after : input.scopeCursor);
    if (input.operation === 'reset' && input.scopeCursor !== undefined && progress.phase !== 'records') return conflict();
    let selectedScope: Awaited<ReturnType<typeof selectScope>>;
    let page: { keys: string[]; nextCursor: string | null };
    if (input.operation === 'preview' && progress.phase === 'scope') {
      const discovery = await recoveryInventoryPage(this.ctx.storage, sourceId, progress.after);
      selectedScope = await selectScope(await ownedCandidates(discovery.keys));
      if (!selectedScope) {
        await current();
        return { items: [], nextCursor: discovery.nextCursor
          ? JSON.stringify({ phase: 'scope', after: discovery.nextCursor }) : null };
      }
      // Earlier discovery pages disclosed no rows; traverse records once from
      // the beginning so conflicts preceding a late owned anchor are included.
      page = progress.after ? await recoveryInventoryPage(this.ctx.storage, sourceId) : discovery;
    } else {
      if (progress.phase === 'records') {
        const owned = await ownedCandidates([progress.anchor.key]);
        if (input.operation === 'preview' && owned[0]?.record.version !== progress.anchor.version) return conflict();
        selectedScope = await selectScope(owned);
      } else {
        // Direct reset callers can use their selected entries as scope witnesses.
        // The browser also retains its preview witness for malformed entries.
        selectedScope = await selectScope(await ownedCandidates(entries.map(item => item.key)));
      }
      if (!selectedScope) return conflict();
      page = input.operation === 'preview'
        ? await recoveryInventoryPage(this.ctx.storage, sourceId, progress.after)
        : { keys: entries.map(item => item.key), nextCursor: null };
    }
    const { scope, anchor } = selectedScope;
    const anchorVersion = anchor.version;
    const scopeCursor = JSON.stringify({ phase: 'records', anchor });
    const approvedScope = scope;
    const inspected: RecoveryInspection[] = [];
    const proofs = new Map<string, RecoveryFacts>();
    for (const key of page.keys) {
      if (!key.startsWith(scope.prefix)) {
        if (input.operation === 'reset') return conflict();
        continue;
      }
      const item = await inspect(this.ctx.storage, key);
      const proof = await facts(item);
      proofs.set(key, proof);
      if (item.record.status === 'owned') {
        item.record = { ...item.record, resettable: proof.resettable, reason: proof.reason,
          ...(item.record.coordination === undefined && proof.resettable && proof.invocation !== undefined ? { invocation: proof.invocation } : {}) };
      }
      inspected.push(item);
    }
    const response = inspected.length ? await callApplicationRecovery(this.env as Env, application, 'reset', JSON.parse(selection.installation.configurationJson),
      inspected.map(item => item.record), requestId, current) : { items: [] };
    const choices = new Map(response.items.map(item => [item.key, item]));
    if (input.operation === 'preview') {
      await current();
      return { items: inspected.map(item => {
        const choice = choices.get(item.record.key);
        return { key: item.record.key, version: item.record.version, label: choice?.label ?? item.record.key,
          status: item.record.resettable && choice?.disposition === 'reset' ? 'resettable' : 'blocked',
          reason: item.record.resettable ? choice?.reason ?? 'package-declined' : item.record.reason };
      }), nextCursor: page.nextCursor ? JSON.stringify({ phase: 'records', anchor, after: page.nextCursor }) : null,
      scopeCursor };
    }
    // The old generation is already irreversibly fenced. Re-read its proof before
    // entering the local CAS transaction; the transaction never calls an actor.
    for (const item of inspected) {
      const original = proofs.get(item.record.key);
      if (original?.resettable) {
        const fresh = await facts(item);
        if (!fresh.resettable || fresh.proofDigest !== original.proofDigest) proofs.set(item.record.key, { resettable: false, reason: 'facts-changed' });
      }
    }
    await current();
    return this.ctx.storage.transaction(async tx => {
      currentLocal();
      const previous = await replay(tx);
      if (previous) return previous;
      const anchor = await inspect(tx, approvedScope.anchorKey);
      if (anchor.record.status !== 'owned' || anchor.record.version !== anchorVersion) return conflict();
      const result: Result = { requestId, reset: 0, skipped: [] };
      let bytes = 0;
      for (const entry of entries) {
        const old = inspected.find(item => item.record.key === entry.key)!;
        const latest = await inspect(tx, entry.key);
        const proof = proofs.get(entry.key);
        const choice = choices.get(entry.key);
        const ledgerRow = latest.raw && this.ctx.storage.sql.exec<{ data: string }>(
          'SELECT data FROM operator_admissions WHERE activity_id=?', latest.raw.activityId).toArray()[0];
        if (entry.version !== old.record.version || latest.record.version !== entry.version
          || latest.record.status !== 'owned' || !latest.raw
          || JSON.stringify(ledgerRow ? JSON.parse(ledgerRow.data) : null) !== originalLedgers.get(latest.raw.activityId)) { result.skipped.push({ key: entry.key, reason: 'version-or-owner-changed' }); continue; }
        if (!proof?.resettable || choice?.disposition !== 'reset' || choice.value === undefined) {
          result.skipped.push({ key: entry.key, reason: proof?.resettable ? choice?.reason ?? 'package-declined' : proof?.reason ?? 'facts-unavailable' }); continue;
        }
        const released = await releaseApplicationState(tx, latest, { sourceId, actorHash: ownerKey, requestId,
          proofDigest: proof.proofDigest, value: choice.value, scope: coordinationScope });
        bytes += released.bytes;
        if (bytes > 1024 * 1024) return conflict();
        result.reset++;
      }
      currentLocal();
      await tx.put(requestKey, { digest: requestDigest, result });
      return result;
    });
  }

  /** Read/fence an original owned execution, never wake or observe an old SDK job. */
  async applyApplicationExecution(binding: RuntimeApplicationStateBinding, request: ApplicationExecutionRequest): Promise<unknown> {
    if (!('activityId' in request)) {
      return this.applyCoordinationExecution(binding, request);
    }
    const unavailable = () => ({ status: 'unavailable' as const, activityId: request.activityId });
    try {
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(request.activityId) || request.activityId === binding.activityId
        || !/^[a-f0-9]{64}$/.test(request.version)) return unavailable();
      if (!['read', 'read-delivery', 'retire'].includes(request.operation)) return unavailable();
      const selected = this.managementSelection(binding.installationId, binding.ownerKey);
      if (!selected.ok) return unavailable();
      const [{ storageKey, privateKey }] = await applicationStateLocations(binding.sourceId, [request.key],
        selected.value.installation.personalOwnerKey ? binding : undefined);
      const readCurrent = async () => {
        if (!this.applicationStateCurrent(binding)) return null;
        const read = await this.#applyApplicationState(binding, { operation: 'read', keys: [request.key] });
        if (!('entries' in read) || !read.entries) return null;
        const entry = read.entries[0];
        if (entry?.status !== 'value' || entry.version !== request.version) return null;
        // The public value is application-authored. Only the actual private
        // envelope, in this same current/version guard, can select a delivery.
        return this.ctx.storage.transaction(async tx => {
          if (!this.applicationStateCurrent(binding)) return null;
          const summary = await tx.get<OperatorBrowserSummary>(`owner-activity:${binding.ownerKey}:${binding.activityId}`);
          if (!summary || summary.operatorId !== binding.operatorId || !['queued', 'running'].includes(summary.executionStatus)) return null;
          const shared = await tx.get<import('./application-state').StateRecord>(storageKey);
          const raw = shared === undefined && privateKey ? await tx.get<import('./application-state').StateRecord>(privateKey) : shared;
          if (!raw || await recoveryDigest(`record:${JSON.stringify(raw)}`) !== request.version
            || raw.schemaVersion !== 1 || raw.sourceId !== binding.sourceId || raw.key !== request.key
            || raw.ownerKey !== binding.ownerKey || raw.installationId !== binding.installationId) return null;
          return this.applicationStateCurrent(binding) ? { entry, raw } : null;
        });
      };
      const current = await readCurrent();
      if (!current) return { status: 'conflict' as const, activityId: request.activityId };
      const { entry, raw: actualStateRecord } = current;
      const value = entry.value;
      if (request.operation === 'read-delivery') {
        if (!actualStateRecord || actualStateRecord.activityId !== request.activityId
          || !actualStateRecord.originDelivery) return unavailable();
      } else if (!value || typeof value !== 'object' || Array.isArray(value) || value.activityId !== request.activityId) return unavailable();
      const ledger = await this.getManagementAdmission(request.activityId, binding.ownerKey);
      // A child-supplied activity ID never grants authority over an absent or unrelated Activity.
      if (!ledger || ledger.activityId !== request.activityId || ledger.installationId !== actualStateRecord.installationId
        || actualStateRecord.activityId !== request.activityId) return unavailable();
      const { installationId, selection: { installation, operator, release } } = ledger;
      if (installation.id !== installationId || installation.operatorId !== operator.id || release.operatorId !== operator.id
        || operator.repositoryId !== binding.sourceRepositoryId || operator.id !== binding.operatorId
        || request.operation === 'retire' && installationId !== binding.installationId) return unavailable();
      const pins = { operatorRevision: ledger.expectedOperatorRevision, installationRevision: ledger.expectedInstallationRevision,
        controlsRevision: ledger.expectedControlsRevision, releaseId: release.id, bundleDigest: release.bundleDigest };
      const authority: ApplicationExecutionAuthority = { version: 1, current: binding,
        original: { activityId: request.activityId, installationId, operatorId: operator.id,
          sourceRepositoryId: operator.repositoryId, ownerKey: binding.ownerKey,
          owner: { subject: binding.human.subject, email: binding.human.email, issuer: binding.human.issuer,
            audiences: [...binding.human.audiences] }, pins,
          ...(request.operation === 'read-delivery' ? { delivery: actualStateRecord.originDelivery!,
            generation: actualStateRecord.generation } : {}) },
        ledger: { ok: true, receipt: ledger } };
      // Only the current immutable admission may enable observation. This flag
      // is not original policy and never grants execution or historical capture.
      try {
        const current = await this.getManagementAdmission(binding.activityId, binding.ownerKey);
        const logging = current?.selection.operator.policy.loggingEnabled;
        authority.observationLoggingEnabled = !!current && (logging === undefined || logging === true);
      } catch { /* Unproven observation policy withholds capture, not execution facts. */ }
      // Actual JSON is validated by the owning Activity. Keep opaque payloads
      // behind a narrow RPC port instead of recursively mapping their type graph.
      const activity: {
        readApplicationExecutionFacts(authority: ApplicationExecutionAuthority): Promise<ApplicationExecutionFacts>;
        retireApplicationExecution(authority: ApplicationExecutionAuthority): Promise<ApplicationExecutionRetirement>;
      } | undefined = (this.env as Env).OPERATOR_ACTIVITY?.getByName(request.activityId);
      if (!activity) return unavailable();
      if (!await readCurrent()) return { status: 'conflict' as const, activityId: request.activityId };
      const facts = await activity.readApplicationExecutionFacts(authority);
      if (!await readCurrent()) return { status: 'conflict' as const, activityId: request.activityId };
      if (request.operation === 'read-delivery') return facts.status === 'delivery' ? facts : unavailable();
      if (request.operation === 'read') {
        if (facts.status === 'never-started') return { status: 'value' as const, activityId: request.activityId, terminal: null };
        if (facts.status !== 'value') return unavailable();
        const { status: _status, activityId: _activityId, ...terminal } = facts;
        return { status: 'value' as const, activityId: request.activityId, terminal };
      }
      if (facts.status !== 'never-started') return { status: 'held' as const, activityId: request.activityId };
      const result = await activity.retireApplicationExecution({ ...authority, proofVersion: facts.proofVersion });
      if (!await readCurrent()) return { status: 'conflict' as const, activityId: request.activityId };
      return { status: result.status, activityId: request.activityId };
    } catch { return unavailable(); }
  }

  /** Parent-only pinned bytes; never exposed through management/user storage APIs or refreshed from latest. */
  async getManagementBundle(digest: string): Promise<Uint8Array | null> {
    return this.storedBundle(digest);
  }

  private storedBundle(digest: string): Uint8Array | null {
    if (!/^[0-9a-f]{64}$/.test(digest)) return null;
    this.managementSchema();
    const rows = this.ctx.storage.sql.exec<{ part: number; bytes: ArrayBuffer }>('SELECT part,bytes FROM operator_bytes WHERE digest=? ORDER BY part', digest).toArray();
    if (!rows.length || rows.some((row, i) => row.part !== i)) return null;
    const size = rows.reduce((n, row) => n + row.bytes.byteLength, 0);
    if (size > 8 * 1024 * 1024) return null;
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const row of rows) { bytes.set(new Uint8Array(row.bytes), offset); offset += row.bytes.byteLength; }
    return bytes;
  }

  async getManagementConfigurationHistory(installationId: string, revision: number, ownerKey?: string): Promise<ManagementInstallation | null> {
    this.managementSchema();
    const row = this.ctx.storage.sql.exec<{ data: string }>('SELECT data FROM operator_configuration_history WHERE installation_id=? AND revision=?', installationId, revision).toArray()[0];
    if (!row) return null;
    const installation = this.parseManagementInstallation(row.data);
    return installationVisibleTo(installation, ownerKey) ? installation : null;
  }

  /** Read-only legacy default-installation adapter; no eager conversion or changed legacy authority. */
  async getLegacyDefaultInstallation(operatorId: string): Promise<OperatorRegistryResult<{ id: string; operatorId: string; name: string; revision: number; enabled: boolean; artifactDigest: string | null; policyJson: string | null }>> {
    const detail = await this.getAdminDetail(operatorId);
    if (!detail.ok) return detail;
    return { ok: true, value: { id: operatorId, operatorId, name: 'default', revision: detail.value.registration.revision,
      enabled: detail.value.registration.enabled, artifactDigest: detail.value.registration.approvedArtifactDigest, policyJson: detail.value.policyJson } };
  }

  /** Activity-owned, credential-free index for exact browser account lookups. */
  async upsertOwnedActivity(ownerKey: string, summary: OperatorBrowserSummary,
    observed?: OperatorBrowserSummary): Promise<void> {
    if (!/^[0-9a-f]{64}$/.test(ownerKey) || !/^[A-Za-z0-9_-]{1,128}$/.test(summary.activityId)) return;
    await this.ctx.storage.transaction(async tx => {
      const indexKey = `owner-activities:${ownerKey}`;
      const summaryKey = `owner-activity:${ownerKey}:${summary.activityId}`;
      const countKey = `owner-working-count:${ownerKey}`;
      const current = await tx.get<string[]>(indexKey) ?? [];
      const prior = await tx.get<OperatorBrowserSummary>(summaryKey);
      if (observed) {
        if (!prior) return;
        // Refresh only the row actually observed, including when publications share a timestamp.
        const fields = Object.keys({ ...prior, ...observed }) as (keyof OperatorBrowserSummary)[];
        if (fields.some(key => key === 'resultSummary'
          ? (['assessed', 'merged', 'notMerged', 'deferred', 'unknown'] as const)
            .some(field => prior.resultSummary?.[field] !== observed.resultSummary?.[field])
          : key === 'inferenceSelection' || key === 'authFailure'
            ? JSON.stringify(prior[key]) !== JSON.stringify(observed[key])
            : prior[key] !== observed[key])) return;
      }
      let count = await tx.get<number>(countKey);
      if (count === undefined) {
        // Existing owner summaries may outlive the 100-entry display index. Rebuild once,
        // then maintain the count transactionally across subsequent evictions and updates.
        count = 0;
        let startAfter: string | undefined;
        for (;;) {
          const saved = await tx.list<OperatorBrowserSummary>({ prefix: `owner-activity:${ownerKey}:`, limit: 256,
            ...(startAfter ? { startAfter } : {}) });
          for (const item of saved.values()) if (workingActivity(item.executionStatus)) count++;
          if (saved.size < 256) break;
          startAfter = [...saved.keys()].at(-1);
        }
      }
      const wasWorking = prior ? workingActivity(prior.executionStatus) : false;
      const isWorking = workingActivity(summary.executionStatus);
      if (wasWorking !== isWorking) count += isWorking ? 1 : -1;
      const reason = attentionReason(summary);
      if (wasWorking !== isWorking || (prior && attentionReason(prior)) !== reason) {
        // A new problem invalidates the observed receipt even when the working
        // total is unchanged or this run no longer appears in browsing history.
        const readKey = `owner-run-read:${ownerKey}`;
        const notices: RunNotices = await tx.get<RunNotices>(readKey) ?? { pending: [], outstanding: 0, revision: 0 };
        let outstanding = notices.outstanding;
        if (notices.receipt) {
          const key = `owner-run-notice:${ownerKey}:${summary.activityId}`;
          const counted = await tx.get<string>(key) === notices.receipt;
          if (!isWorking && !reason) {
            if (counted) outstanding--;
            await tx.delete(key);
          } else if (!counted && (reason || !wasWorking)) {
            await tx.put(key, notices.receipt);
            outstanding++;
          }
        }
        await tx.put(readKey, { ...notices, outstanding, revision: notices.revision + 1 });
      }
      // Status updates do not change admission order, even after a row leaves the index.
      if (prior) {
        await tx.put(summaryKey, structuredClone(summary));
        await tx.put(countKey, count);
        return;
      }
      // Retain at most 20 visible rows per operator.
      const candidates = [summary.activityId, ...current];
      const seen = new Map<string, number>();
      const ids: string[] = [];
      for (const id of candidates) {
        const item = id === summary.activityId ? summary
          : await tx.get<OperatorBrowserSummary>(`owner-activity:${ownerKey}:${id}`);
        if (!item) continue;
        const size = seen.get(item.operatorId) ?? 0;
        if (size >= 20) continue;
        seen.set(item.operatorId, size + 1);
        ids.push(id);
        if (ids.length === 100) break;
      }
      if (!prior) {
        const sequence = (await tx.get<number>(`owner-admissions:${ownerKey}`) ?? 0) + 1;
        await tx.put(`owner-admissions:${ownerKey}`, sequence);
        // Per-Operator eviction leaves gaps. Preserve the observed sequence of each retained ID,
        // not an offset from the newest run, without changing the public activity projection.
        const key = `owner-admission-index:${ownerKey}`;
        const priorSequences = new Map(await tx.get<[string, number][]>(key) ?? []);
        const retained = ids.map((id): [string, number] => [id, id === summary.activityId ? sequence
          : priorSequences.get(id) ?? sequence - 1 - current.indexOf(id)]);
        await tx.put(key, retained);
      }
      await tx.put(indexKey, ids);
      await tx.put(summaryKey, structuredClone(summary));
      await tx.put(countKey, count);
    });
  }

  async listOwnedActivities(ownerKey: string): Promise<OperatorBrowserSummary[]> {
    if (!/^[0-9a-f]{64}$/.test(ownerKey)) return [];
    const ids = await this.ctx.storage.get<string[]>(`owner-activities:${ownerKey}`) ?? [];
    const values = await Promise.all(ids.slice(0, 100).map(id =>
      this.ctx.storage.get<OperatorBrowserSummary>(`owner-activity:${ownerKey}:${id}`)));
    const existing = values.filter((value): value is OperatorBrowserSummary => value !== undefined);
    const pending = await this.pendingOwnedPreparations(ownerKey, ids);
    const uncertain = pending
      .map(item => ({ activityId: item.activityId, operatorId: item.operatorId,
        executionStatus: 'unknown' as const, cleanupStatus: 'pending' as const,
        collectionStatus: 'unavailable' as const, attention: true, sessionId: null,
        source: 'pr-boundary', updatedAt: Date.now() }));
    const counts = new Map<string, number>();
    return [...uncertain, ...existing].filter(item => {
      const count = counts.get(item.operatorId) ?? 0;
      if (count >= 20) return false;
      counts.set(item.operatorId, count + 1);
      return true;
    }).slice(0, 100);
  }

  /** Match the bounded owner list. A reservation can outlive even an evicted summary. */
  private async pendingOwnedPreparations(ownerKey: string, retained: string[],
    storage: Pick<DurableObjectStorage, 'get'> = this.ctx.storage) {
    this.managementSchema();
    const rows = this.ctx.storage.sql.exec<{ activityId: string; operatorId: string }>(
      `SELECT json_extract(data,'$.activityId') AS activityId, json_extract(data,'$.operatorId') AS operatorId
       FROM operator_boundary_preparations
       WHERE json_extract(data,'$.ownerKey')=? AND json_extract(data,'$.phase')='pending'
       ORDER BY repository_id DESC,pull_request DESC LIMIT 100`, ownerKey).toArray();
    const known = new Set(retained);
    const pending = rows.filter(row => {
      if (known.has(row.activityId)) return false;
      known.add(row.activityId);
      return true;
    });
    if (!pending.length) return [];
    const key = (id: string) => `owner-activity:${ownerKey}:${id}`;
    const recorded = await storage.get<OperatorBrowserSummary>(pending.map(row => key(row.activityId)));
    return pending.filter(row => !recorded.has(key(row.activityId)));
  }

  /** Persisted working totals include evicted runs; unrecorded preparations need attention
   * independently. No Activity RPC, credential read or result collection. */
  private async runNotifications(ownerKey: string, storage: Pick<DurableObjectStorage, 'get'> = this.ctx.storage) {
    const [ids, index, admitted, seen, working, read] = await Promise.all([
      storage.get<string[]>(`owner-activities:${ownerKey}`), storage.get<[string, number][]>(`owner-admission-index:${ownerKey}`),
      storage.get<number>(`owner-admissions:${ownerKey}`), storage.get<number>(`owner-admissions-read:${ownerKey}`),
      storage.get<number>(`owner-working-count:${ownerKey}`), storage.get<RunNotices>(`owner-run-read:${ownerKey}`),
    ]);
    const pending = (await this.pendingOwnedPreparations(ownerKey, ids ?? [], storage)).map(row => row.activityId);
    const sequences = new Map(index);
    const keys = (ids ?? []).slice(0, 100).map(id => `owner-activity:${ownerKey}:${id}`);
    const summaries = keys.length ? await storage.get<OperatorBrowserSummary>(keys) : new Map<string, OperatorBrowserSummary>();
    let active = 0;
    let terminal = 0;
    for (const [position, key] of keys.entries()) {
      const item = summaries.get(key);
      if (!item) continue;
      if (workingActivity(item.executionStatus)) { active++; continue; }
      const sequence = sequences.get(item.activityId) ?? (admitted ?? 0) - position;
      // After an explicit mark, outstanding already counts all new attention,
      // including unread admissions. Only ordinary unread results remain here.
      if (attentionReason(item) ? !read?.receipt : sequence > (seen ?? 0)) terminal++;
    }
    const count = (read?.receipt ? read.outstanding : Math.max(active, working ?? 0)) + terminal
      + pending.filter(id => !read?.pending.includes(id)).length;
    const revision = read?.revision ?? 0;
    const receipt = packageHash(JSON.stringify([ownerKey, admitted, seen, working, revision, pending, read?.receipt]));
    return { count, through: admitted ?? 0, snapshot: { receipt, pending, revision, outstanding: 0 } };
  }

  async markRunNotificationsRead(human: VerifiedHumanAccessClaims, receipt: string) {
    const mode = operatorDeployment(this.env as Env);
    if (!mode || human.expiresAt * 1000 <= Date.now()) return false;
    const ownerKey = await operatorOwnerKey(human);
    const allowed = () => human.expiresAt * 1000 > Date.now()
      && operatorRights(human, this.managementControls(), mode === 'onboarding').sharedUse;
    if (!allowed()) return false;
    return this.ctx.storage.transaction(async tx => {
      const { count, through, snapshot } = await this.runNotifications(ownerKey, tx);
      if (!count || receipt !== snapshot.receipt || !allowed()) return false;
      await tx.put(`owner-admissions-read:${ownerKey}`, through);
      await tx.put(`owner-run-read:${ownerKey}`, snapshot);
      return true;
    });
  }

  async operatorNotifications({ human, platformAdmin }: SubmissionActor, withReceipt = false) {
    const mode = operatorDeployment(this.env as Env);
    if (!mode || !(human.expiresAt * 1000 > Date.now())) return null;
    const ownerKey = await operatorOwnerKey(human);
    const eligible = operatorRights(human, this.managementControls(), mode === 'onboarding').sharedUse;
    const runs = eligible ? await this.runNotifications(ownerKey) : undefined;
    const controls = this.managementControls();
    const rights = operatorRights(human, controls, mode === 'onboarding');
    if (!(human.expiresAt * 1000 > Date.now()) || (!rights.sharedUse && !platformAdmin)) return null;
    const sql = this.ctx.storage.sql;
    const updates = rights.use ? this.catalogUpdates(human, ownerKey, controls).size : 0;
    const returned = new Set<string>();
    if (rights.use && rights.createPrivate && controls.capabilityLimits) {
      // Narrow to this owner's private pins with feedback, then apply the same newest-proposal
      // and capability checks as the creator view. Never count a superseded review.
      const candidates = sql.exec<{ id: string }>(`SELECT DISTINCT i.id FROM operator_installations i
        JOIN operator_submissions s ON json_extract(s.data,'$.originalId')=i.operator_id
        WHERE json_extract(i.data,'$.personalOwnerKey')=? AND json_type(i.data,'$.catalog') IS NULL
          AND json_extract(s.data,'$.status')='changes'`, ownerKey);
      for (const { id } of candidates) {
        const submission = this.creatorSubmission(id, human, ownerKey);
        if (submission?.previous?.status === 'changes') returned.add(submission.previous.id);
      }
    }
    const submissions = platformAdmin ? sql.exec<{ total: number }>(`SELECT count(*) total FROM operator_submissions
      WHERE json_extract(data,'$.status')='pending'`).one().total : undefined;
    return { runs: rights.sharedUse ? runs?.count ?? 0 : 0, updates, changes: returned.size,
      ...(withReceipt && rights.sharedUse && runs?.count ? { runReceipt: runs.snapshot.receipt } : {}),
      ...(submissions !== undefined && { submissions }) };
  }

  /** Reading the dropdown acknowledges only the admissions observed by that browser. */
  async acknowledgeOwnedActivities(ownerKey: string, through: number): Promise<{ unreadCount: number }> {
    if (!/^[0-9a-f]{64}$/.test(ownerKey) || !Number.isSafeInteger(through) || through < 0) return { unreadCount: 0 };
    return this.ctx.storage.transaction(async tx => {
      const latest = await tx.get<number>(`owner-admissions:${ownerKey}`) ?? 0;
      const key = `owner-admissions-read:${ownerKey}`;
      const seen = await tx.get<number>(key) ?? 0;
      const read = Math.max(seen, Math.min(through, latest));
      await tx.put(key, read);
      return { unreadCount: Math.max(0, latest - read) };
    });
  }

  /** Cursor names the last seen row in this owner's retained browsing index. */
  async listOwnedActivityPage(ownerKey: string, after: string | null): Promise<{
    items: OperatorBrowserSummary[]; nextCursor: string | null; workingCount: number;
    unreadCount: number; latestSequence: number }> {
    // Bound acknowledgment to admissions known before collecting this page.
    const latestSequence = await this.ctx.storage.get<number>(`owner-admissions:${ownerKey}`) ?? 0;
    const items = await this.listOwnedActivities(ownerKey);
    const position = after === null ? 0 : items.findIndex(item => item.activityId === after) + 1;
    if (after !== null && position === 0) throw new Error('Activity history changed');
    const page = items.slice(position, position + 5);
    const savedCount = await this.ctx.storage.get<number>(`owner-working-count:${ownerKey}`);
    const lastRead = await this.ctx.storage.get<number>(`owner-admissions-read:${ownerKey}`) ?? 0;
    const indexedWorking = items.filter(item => workingActivity(item.executionStatus)).length;
    return { items: page, nextCursor: position + 5 < items.length ? page.at(-1)!.activityId : null,
      workingCount: Number.isSafeInteger(savedCount) && savedCount! >= 0
        ? Math.max(savedCount!, indexedWorking) : indexedWorking,
      unreadCount: Math.max(0, latestSequence - lastRead), latestSequence };
  }

  private applicationScheduleContext(): Parameters<typeof runApplicationSchedules>[0] {
    return { storage: this.ctx.storage, env: this.env as Env,
      resolve: (installationId, ownerKey) => this.resolveManagementExecution(installationId, ownerKey),
      waitUntil: work => this.ctx.waitUntil(work), runtimeContext: this.ctx };
  }

  async activateApplicationSchedule(input: { installationId: string; revision: number; authority: OperatorExecutionAuthority }) {
    return activateSchedule(this.applicationScheduleContext(), input);
  }

  async deactivatePersonalSchedule(input: { installationId: string; revision: number; human: VerifiedHumanAccessClaims })
    : Promise<OperatorRegistryResult<{ revision: number }>> {
    const { installationId, revision, human } = input;
    const ownerKey = await operatorOwnerKey(human);
    this.managementSchema();
    // Fence every handoff and callback first, even if updating the alarm loses its acknowledgement.
    const result = this.ctx.storage.transactionSync((): OperatorRegistryResult<{ revision: number }> => {
      const selected = this.managementExecution(installationId, ownerKey);
      if (!selected.ok) return selected;
      const { installation, operator, sourceLimits } = selected.value;
      if (installation.personalOwnerKey !== ownerKey || !sourceLimits?.automatic || !operator.scheduleAudience
        || !inOperatorAudience(human, operator.scheduleAudience) || !canInvokeOperator(human, operator)) {
        return { ok: false, reason: 'not-found' };
      }
      if (installation.revision !== revision) return { ok: false, reason: 'revision-conflict' };
      this.saveInstallation({ ...installation, revision: revision + 1 });
      return { ok: true, value: { revision: revision + 1 } };
    });
    if (result.ok) await retirePersonalSchedule(this.applicationScheduleContext(), installationId, ownerKey, revision);
    return result;
  }

  async applicationScheduleStatus(installationId: string, ownerKey: string) {
    return scheduleStatus(this.applicationScheduleContext(), installationId, ownerKey);
  }

  async alarm(): Promise<void> {
    await runApplicationSchedules(this.applicationScheduleContext());
  }

  /** Private observation reads belong to Registry, including Actor-relayed pre-admission evidence. */
  async readOwnerRawCaptures(credential: OwnerRawReadCredential, input: OwnerRawReadRequest): Promise<Response> {
    try {
      const request = parseOwnerRawReadRequest(input);
      const reader = await requireOwnerRawReader(this.env as Env, credential);
      if (request.scope.kind !== 'observation') return ownerRawReadUnavailable();
      // Authenticated encrypted locators pin historical provenance. No current registration,
      // Activity admission, execution authority or mutable logging setting is consulted.
      const storage = await createOwnerRawCaptureStorage(this.env as Env, this.ctx.storage, reader.guard);
      return await readOwnerRawCapturePage({ request, ownerKey: reader.ownerKey,
        storage: { ...storage, authorizePass: reader.authorize } });
    } catch { return ownerRawReadUnavailable(); }
  }

  /** Trusted Root-only persistence for pre-admission observations; never an installed SDK/browser capability. */
  async retainRawObservation(input: { binding: RawCaptureBinding; records: Array<{ stage: string; value: unknown }>;
    termination: RawCaptureReceipt['termination']; failed: boolean }): Promise<RawCaptureReceipt> {
    if (input.binding.scope.kind !== 'observation') throw new Error('Raw observation unavailable');
    const capture = createRawCapture({ enabled: true, binding: input.binding,
      storage: () => createOwnerRawCaptureStorage(this.env as Env, this.ctx.storage, async () => {}),
      schedule: work => this.ctx.waitUntil(work) });
    for (const record of input.records) capture.record(record.stage, () => record.value);
    const receipt = await capture.finish(input.termination);
    return input.failed ? { ...receipt, status: 'incomplete' } : receipt;
  }

  async getOwnedActivity(ownerKey: string, activityId: string): Promise<OperatorBrowserSummary | null> {
    if (!/^[0-9a-f]{64}$/.test(ownerKey) || !/^[A-Za-z0-9_-]{1,128}$/.test(activityId)) return null;
    return await this.ctx.storage.get<OperatorBrowserSummary>(`owner-activity:${ownerKey}:${activityId}`) ?? null;
  }
}
