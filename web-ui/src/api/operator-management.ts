/** Dedicated management client; legacy endpoint administration remains unchanged. */
import { z } from 'zod';
import { baseFetch } from './fetch-helper';
import { operatorActivitySummarySchema, safePiAuthFailureSchema, inferenceSelectionSchema, validCleanupRelease } from './operator-activities';
import { dispatcherCapacityKeys, type DispatcherCapacityKey, type DispatcherCapacityPolicy } from '../../../src/operators/dispatcher-capacity-limits';
export { dispatcherCapacityFields, dispatcherCapacityKeys, pickDispatcherCapacities, validDispatcherCapacities } from '../../../src/operators/dispatcher-capacity-limits';
export type { DispatcherCapacityKey, DispatcherCapacityPolicy } from '../../../src/operators/dispatcher-capacity-limits';

export const piReasoningLevels = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export type PiReasoningLevel = typeof piReasoningLevels[number];

// Decode the management wire contract with this package's Zod instance, not
// the backend execution-policy module and its server-side dependencies.
const uniquePolicyItems = <T extends z.ZodType<string>>(item: T, max = 128) => z.array(item).max(max)
  .refine(values => new Set(values).size === values.length);
const policyRouteId = z.string().min(1).max(128).refine(value => value.trim() === value);
const policyReasoning = z.enum(piReasoningLevels);
const inferencePolicySchema = z.strictObject({
  allowedSources: uniquePolicyItems(z.enum(['managed', 'pi-native']), 2).optional(),
  routeIds: uniquePolicyItems(policyRouteId), defaultRouteId: policyRouteId.nullable(),
  reasoningLevels: uniquePolicyItems(policyReasoning, 7), defaultReasoningLevel: policyReasoning.nullable(),
  inheritUserDefaults: z.boolean(),
}).refine(value => (value.defaultRouteId === null || value.routeIds.includes(value.defaultRouteId))
  && (value.defaultReasoningLevel === null || value.reasoningLevels.includes(value.defaultReasoningLevel)));

// Use this package's Zod instance; shared metadata stays independent of backend dependencies.
const dispatcherCapacityShape = Object.fromEntries(dispatcherCapacityKeys.map(key => [key,
  z.number().int().positive().safe().optional(),
])) as { [K in DispatcherCapacityKey]: z.ZodOptional<z.ZodNumber> };
const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const revision = z.number().int().positive();
const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const grantSchema = z.object({ users: z.array(z.string()).max(128),
  groups: z.array(z.object({ issuer: z.string(), id: z.string() })).max(128) });
export const DEFAULT_DISPATCHER_OPERATION_LIMIT = 1024;
export const MAX_DISPATCHER_OPERATION_LIMIT = Number.MAX_SAFE_INTEGER;
export const DEFAULT_INFERENCE_REQUEST_BYTES = 1_048_576;
export const DEFAULT_SUBMISSION_ATTEMPT_LIMIT = 1024;
export const MAX_INFERENCE_REQUEST_BYTES = Number.MAX_SAFE_INTEGER;
export const DEFAULT_SOURCE_RESPONSE_BYTES = 1_048_576;
export const MAX_SOURCE_RESPONSE_BYTES = Number.MAX_SAFE_INTEGER;
const sourceResponseBytes = z.number().int().positive().max(MAX_SOURCE_RESPONSE_BYTES).optional();
export const policySchema = z.strictObject({ capabilities: z.array(z.string()).max(32), resourceProfileId: z.string().nullable(), sourceResponseBytes,
  inference: inferencePolicySchema.optional() });
export type ManagementGrant = z.infer<typeof grantSchema>;
export type ManagementPolicy = z.infer<typeof policySchema>;
const displayName = z.string().min(1).max(256).optional();
const summarySchema = z.object({ id, displayName, name: z.string().optional(), description: z.string().optional(),
  installedGithubReleaseId: z.number().int().positive().optional(), installedTagName: z.string().optional(), installedPublishedAt: z.string().datetime().optional(),
  installationCount: z.number().int().nonnegative().optional(), repositoryUrl: z.string().optional(), repositoryId: z.number().int().positive().optional(),
  profile: z.enum(['conductor', 'dispatcher']), realm: z.enum(['internal', 'external']), enabled: z.boolean() });
const operatorSchema = summarySchema.extend({ revision, catalogRemoved: z.literal(true).optional(), repositoryId: z.number().int().positive(),
  repositoryUrl: z.string(), managers: grantSchema, invokers: grantSchema,
  policy: policySchema.extend({ ...dispatcherCapacityShape, inferenceRequestBytes: z.number().int().positive().max(MAX_INFERENCE_REQUEST_BYTES).optional(),
    submissionAttemptLimit: z.number().int().positive().safe().optional(),
    operationLimit: z.number().int().positive().max(MAX_DISPATCHER_OPERATION_LIMIT).optional(), loggingEnabled: z.boolean().optional() }),
  source: z.object({ kind: z.literal('github-release'), repositoryUrl: z.string(), repositoryId: z.number().int().positive(),
    credentialConfigured: z.boolean(), approvedWorkflow: z.object({ id: z.number().int().positive(), ref: z.string() }).nullable() }),
});
const supportedApplicationDefinitionSchema = z.strictObject({
  controlVersion: z.literal(1),
  configurationSchema: z.record(z.string(), z.json()).optional(),
  githubWriteRepositoriesPath: z.string().min(2).max(512).optional(),
  recovery: z.strictObject({ label: z.string().min(1).max(256), description: z.string().min(1).max(1024),
    prefix: z.string().min(1).max(1024) }).optional(),
  schedule: z.strictObject({ enabledPath: z.string().min(2).max(512), intervalSecondsPath: z.string().min(2).max(512) }).optional(),
});
export const applicationDefinitionSchema = z.preprocess(value => {
  const marker = z.object({ controlVersion: z.number().int().positive() }).safeParse(value);
  // Future controls are not interpreted by this client. Retain the installation
  // and its upgrade path rather than misreporting a failed inventory request.
  return marker.success && marker.data.controlVersion !== 1 ? undefined : value;
}, supportedApplicationDefinitionSchema.optional());
export type ApplicationDefinition = z.infer<typeof supportedApplicationDefinitionSchema>;
const releaseSchema = z.object({ id, operatorId: id, githubReleaseId: z.number().int().positive(), sourceCommit: z.string(),
  manifestDigest: digest, bundleDigest: digest, interfaceVersion: z.literal(1), approved: z.boolean(), valid: z.boolean().optional(),
  name: z.string().optional(), description: z.string().optional(), version: z.string().optional(), coreVersion: z.string().optional(), intentVersion: z.string().optional(),
  tagName: z.string().min(1).max(256).optional(), publishedAt: z.string().datetime().optional(),
  requestedCapabilities: z.array(z.string()).max(32).optional(), application: applicationDefinitionSchema.optional() });
const installationSchema = z.object({ id, operatorId: id, name: z.string(), releaseId: id.nullable(), revision,
  persistent: z.boolean().optional(), persistenceRevision: z.number().int().nonnegative().safe().optional(),
  enabled: z.boolean(), policy: policySchema.strip(), configuration: z.record(z.string(), z.json()).optional(),
  piReasoningOverride: z.enum(piReasoningLevels).optional() });
const audienceSchema = grantSchema.extend({ mode: z.enum(['nobody', 'everyone', 'selected']) });
const publicationSchema = z.object({ releaseId: id, revision, audience: audienceSchema });
const catalogSchema = z.object({ controlsRevision: z.number().int().nonnegative(), publications: z.array(publicationSchema) });
const detailSchema = z.object({ operator: operatorSchema, releases: z.array(releaseSchema),
  catalog: catalogSchema.extend({ publications: z.array(publicationSchema).max(100) }).optional(),
  installations: z.array(installationSchema), grants: z.object({ managers: grantSchema, invokers: grantSchema }) });
const withdrawal = z.strictObject({ revision, controlsRevision: revision, count: revision, fingerprint: digest });
const listing = withdrawal.extend({ action: z.enum(['remove', 'restore']), count: z.number().int().nonnegative() });
const catalogActions = { listing: listing.optional(), withdrawal: withdrawal.optional() };
const registeredSummary = summarySchema.extend({ approved: z.boolean().optional(), publication: publicationSchema.nullable().optional(), ...catalogActions });
const approvedSummary = z.strictObject({ id, revision, displayName, ...catalogActions, catalogRemoved: z.literal(true).optional(),
  catalogOnly: z.literal(true), profile: z.literal('dispatcher'),
  name: z.string().max(256), description: z.string().max(4096), version: z.string().max(256), approved: z.literal(true).optional(),
  source: z.enum(['local-build', 'github-release']).optional(), repositoryUrl: z.string().max(2048).nullable().optional(),
  updatePin: z.strictObject({ releaseId: id, controlsRevision: revision, publishedAt: z.string().datetime() }).optional(),
  publication: publicationSchema.nullable() });
export type ManagementSummary = z.infer<typeof registeredSummary> | z.infer<typeof approvedSummary>;
export type ManagementRelease = z.infer<typeof releaseSchema>;
export type ManagementDetail = z.infer<typeof detailSchema>;
export interface CatalogQuery { cursor?: string; query?: string; profile?: string; realm?: string; state?: string; removed?: string }
export interface RegistrationInput { repositoryUrl: string; githubPat: string; profile: 'conductor' | 'dispatcher';
  managers: ManagementGrant; invokers: ManagementGrant; policy: ManagementPolicy }
const segment = (value: string) => encodeURIComponent(value);
function request<T>(path: string, schema: z.ZodType<T>, body?: unknown, signal?: AbortSignal): Promise<T> {
  // Absolute same-origin URL also keeps the native Request boundary usable by tests.
  return baseFetch(new URL(`/api/operator-management${path}`, window.location.origin).href,
    { method: body === undefined ? 'GET' : 'POST', ...(body === undefined ? {} : { body: JSON.stringify(body) }), ...(signal && { signal }) },
    { credentials: 'same-origin', schema });
}
export function listManagedOperators(query: CatalogQuery = {}, signal?: AbortSignal) {
  const search = new URLSearchParams({ limit: '50' });
  for (const [key, value] of Object.entries(query)) if (value) search.set(key, value);
  return request(`/operators?${search}`, z.object({ items: z.array(z.union([approvedSummary, registeredSummary])).max(100), cursor: z.string().nullable() }), undefined, signal);
}
const manualInferenceSchema = z.strictObject({ source: z.enum(['pi-native', 'managed']),
  status: z.enum(['profile', 'selected', 'blocked', 'unconfigured', 'unavailable']),
  reason: z.enum(['invocation-denied', 'installation-unavailable', 'installation-disabled', 'policy-denied']).optional(),
  provider: z.string().min(1).max(512).optional(), model: z.string().min(1).max(512).optional(),
  routeId: policyRouteId.optional(), reasoningLevel: policyReasoning.nullable().optional() })
  .refine(value => value.status !== 'selected' || !!value.provider && !!value.model && value.reasoningLevel !== undefined
    && (value.source === 'pi-native' || !!value.routeId));
export type ManualInference = z.infer<typeof manualInferenceSchema>;
const choicesSchema = z.object({ allowGroups: z.boolean().optional(), canRegister: z.boolean().optional(), inference: manualInferenceSchema.optional(), users: z.array(z.string()), groups: z.array(z.object({ issuer: z.string(), id: z.string() })),
  unresolvedGroups: z.array(z.string()).default([]), capabilities: z.array(z.string()), resourceProfileIds: z.array(z.string()),
  ceiling: z.object({ capabilities: z.array(z.string()), resourceProfileIds: z.array(z.string()), sourceResponseBytes }),
  managedRoutes: z.array(z.strictObject({ id: policyRouteId, label: z.string().min(1).max(256),
    reasoningLevels: uniquePolicyItems(policyReasoning, 7) })).max(128)
    .refine(routes => new Set(routes.map(route => route.id)).size === routes.length).optional() });
export type ManagementChoices = z.infer<typeof choicesSchema>;
export const getManagementChoices = (installationId?: string) => request(
  `/options${installationId ? `?${new URLSearchParams({ installationId })}` : ''}`, choicesSchema);
const permissionsSchema = z.object({ use: audienceSchema, createPrivate: audienceSchema, schedule: audienceSchema, manageShared: audienceSchema });
export type OperatorPermissions = z.infer<typeof permissionsSchema>;
const sourceLimitsSchema = z.strictObject({ inference: z.boolean(), githubRead: z.boolean(), githubWrite: z.boolean(),
  httpHosts: z.array(z.string()).max(128), portalTools: z.array(z.string()).max(32), r2: z.boolean(), automatic: z.boolean() });
const capabilityLimitsSchema = z.strictObject({ private: sourceLimitsSchema, curated: sourceLimitsSchema });
export type OperatorCapabilityLimits = z.infer<typeof capabilityLimitsSchema>;
const accessSchema = z.object({ revision: z.number().int().nonnegative(), managers: grantSchema, permissions: permissionsSchema.optional(),
  capabilityLimits: capabilityLimitsSchema.optional(), allowLocalBuilds: z.boolean().optional(),
  ceiling: z.object({ capabilities: z.array(z.string()).max(32), resourceProfileIds: z.array(z.string()).max(128), sourceResponseBytes }) });
export type ManagementAccess = z.infer<typeof accessSchema>;
export const getAccessChoices = () => request('/options?scope=permissions', choicesSchema);
export const getManagementAccess = () => request('/access', accessSchema);
export const saveManagementAccess = (input: ManagementAccess) => request('/access', accessSchema, input);
export const getManagedOperator = (operatorId: string) => request(`/operators/${segment(operatorId)}`, detailSchema);
export const setCatalogDisplayName = (operatorId: string, command: { revision: number; controlsRevision: number; displayName: string }) =>
  request(`/operators/${segment(operatorId)}/display-name`, z.strictObject({ revision }), command);
export const setCatalogListing = (operatorId: string, command: z.infer<typeof listing>) =>
  request(`/operators/${segment(operatorId)}/listing`, z.strictObject({ removed: z.literal(command.action === 'remove'),
    withdrawn: z.literal(command.count) }), command);
export const withdrawCatalogOperator = (operatorId: string, command: z.infer<typeof withdrawal>) =>
  request(`/operators/${segment(operatorId)}/withdraw`, z.strictObject({ withdrawn: revision }), command);
export const setCatalogPublication = (operatorId: string, command: {
  revision: number; controlsRevision: number; publicationRevision: number; releaseId: string;
  bundleDigest: string; manifestDigest: string; audience: OperatorPermissions['use'];
}) => request(`/operators/${segment(operatorId)}/publication`, z.strictObject({ revision }), command);
export const replaceOperatorSource = (operatorId: string, input: { revision: number; repositoryUrl: string; githubPat: string }) =>
  request(`/operators/${segment(operatorId)}/source`, operatorSchema, input);
export const configureInstallation = (installationId: string, input: { revision: number; policy: ManagementPolicy; configuration: unknown; piReasoningOverride?: PiReasoningLevel }) =>
  request(`/installations/${segment(installationId)}/configure`, installationSchema, input);
export const APPLICATION_RECOVERY_BATCH_SIZE = 64;
const recoveryEntrySchema = z.strictObject({ key: z.string().min(1).max(1024), version: digest });
const recoverySkippedSchema = z.strictObject({ key: z.string().min(1).max(1024), reason: z.string().max(256) });
const recoveryCursor = z.string().min(1).max(16 * 1024);
export const applicationRecoveryPreviewSchema = z.strictObject({
  items: z.array(recoveryEntrySchema.extend({ label: z.string().max(256),
    status: z.enum(['resettable', 'blocked']), reason: z.string().max(256) })).max(APPLICATION_RECOVERY_BATCH_SIZE),
  nextCursor: recoveryCursor.nullable(), scopeCursor: recoveryCursor.optional(),
});
export const applicationRecoveryResetInputSchema = z.strictObject({ revision, requestId: z.uuid(), scopeCursor: recoveryCursor.optional(),
  entries: z.array(recoveryEntrySchema).min(1).max(APPLICATION_RECOVERY_BATCH_SIZE)
    .refine(entries => new Set(entries.map(entry => entry.key)).size === entries.length),
});
export const applicationRecoveryResetSchema = z.strictObject({ requestId: z.uuid(),
  reset: z.number().int().nonnegative().max(APPLICATION_RECOVERY_BATCH_SIZE),
  skipped: z.array(recoverySkippedSchema).max(APPLICATION_RECOVERY_BATCH_SIZE),
});
export type ApplicationRecoveryItem = z.infer<typeof applicationRecoveryPreviewSchema>['items'][number];
export type ApplicationRecoveryResetInput = z.infer<typeof applicationRecoveryResetInputSchema>;
export const previewApplicationRecovery = (installationId: string, input: { revision: number; after?: string }) =>
  request(`/installations/${segment(installationId)}/recovery/preview`, applicationRecoveryPreviewSchema,
    z.strictObject({ revision, after: recoveryCursor.optional() }).parse(input));
export const resetApplicationRecovery = (installationId: string, input: ApplicationRecoveryResetInput) =>
  request(`/installations/${segment(installationId)}/recovery/reset`, applicationRecoveryResetSchema,
    applicationRecoveryResetInputSchema.parse(input));

export const registerManagedOperator = (input: RegistrationInput) => request('/operators', operatorSchema, input);
export const refreshManagedReleases = (operatorId: string, revision: number) =>
  request(`/operators/${segment(operatorId)}/releases/refresh`, z.object({ items: z.array(releaseSchema) }), { revision });
export const createInstallation = (operatorId: string, input: { name: string; policy: ManagementPolicy; revision: number; piReasoningOverride?: PiReasoningLevel }) =>
  request(`/operators/${segment(operatorId)}/installations`, installationSchema, input);
export const promoteInstallation = (installationId: string, releaseId: string, revision: number) =>
  request(`/installations/${segment(installationId)}/promote`, installationSchema, { releaseId, revision });
export const setSharedPersistence = (installationId: string, input: { revision: number; operatorRevision: number;
  persistent: boolean; persistenceRevision: number }) => request(`/installations/${segment(installationId)}/persistence`,
    z.strictObject({ persistent: z.literal(input.persistent), persistenceRevision: z.literal(input.persistenceRevision + 1) }), input);
export const enableInstallation = (installationId: string, enabled: boolean, revision: number) =>
  request(`/installations/${segment(installationId)}/enable`, installationSchema, { enabled, revision });
export const saveOperatorGrants = (operatorId: string, input: { managers: ManagementGrant; invokers: ManagementGrant; revision: number }) =>
  request(`/operators/${segment(operatorId)}/grants`, operatorSchema, input);
export const saveOperatorCapabilities = (operatorId: string, input: DispatcherCapacityPolicy & { capabilities: string[]; revision: number; inference?: ManagementPolicy['inference']; sourceResponseBytes?: number; inferenceRequestBytes?: number; operationLimit?: number; loggingEnabled?: boolean; submissionAttemptLimit?: number }) =>
  request(`/operators/${segment(operatorId)}/capabilities`, operatorSchema, input);

// Directed execution stays under the existing owner-scoped activity API.
function activityRequest<T>(suffix: string, schema: z.ZodType<T>, body?: unknown): Promise<T> {
  return baseFetch(new URL(`/api/operator-activities${suffix}`, window.location.origin).href,
    { method: body === undefined ? 'GET' : 'POST', ...(body === undefined ? {} : { body: JSON.stringify(body) }) },
    { credentials: 'same-origin', schema });
}
export const getOwnedActivities = () => activityRequest('', z.object({ items: z.array(operatorActivitySummarySchema).max(100) }));
const catalogUpdate = z.strictObject({ releaseId: id, version: z.string().min(1).max(256), fromReleaseId: id, fromPublicationRevision: revision });
const installedOperatorSchema = z.strictObject({ id, operatorId: id, name: z.string().max(256), testActivityId: id.optional(),
  update: catalogUpdate.optional(),
  persistent: z.literal(true).optional(),
  submissionStatus: z.enum(['draft', 'pending', 'changes', 'approved']).optional(),
  origin: z.enum(['private', 'shared', 'catalog']).optional(), requestedCapabilities: z.array(z.string().max(128)).max(32).optional(),
  trust: z.enum(['local-build', 'github-release']).optional(), repositoryUrl: z.string().max(2048).optional(),
  restriction: z.enum(['inference', 'R2 storage', 'GitHub writes', 'MCP Portal tools', 'network requests']).optional(),
  installationName: z.string().max(256), version: z.string().max(256).nullable(), revision,
  enabled: z.boolean(), approved: z.boolean(), canInvoke: z.boolean(), canManage: z.boolean(),
  profile: z.enum(['conductor', 'dispatcher']), canActivateAutomaticRuns: z.boolean(),
  automaticRunStatus: z.enum(['active', 'expired', 'inactive', 'unconfirmed']).optional(),
  guidedMode: z.enum(['repository', 'legacy-pull-request']).nullable(), repository: z.string().max(201).nullable(),
  automaticRuns: z.boolean().nullable(), repetitionIntervalSeconds: z.number().int().positive().safe().nullable(),
  application: applicationDefinitionSchema.nullable().optional() });
export type InstalledOperator = z.infer<typeof installedOperatorSchema>;
const submissionFacts = z.strictObject({ version: z.string().max(256), name: z.string().max(256), description: z.string().max(4096),
  source: z.enum(['local-build', 'github-release']), repositoryUrl: z.string().max(2048).nullable(), bundleDigest: digest, manifestDigest: digest,
  permissions: z.array(z.string()), capabilities: z.array(z.string()), setup: z.array(z.string()), destinations: z.array(z.string()),
  controlsRevision: revision, revision, valid: z.boolean(), feedback: z.string().max(2048).optional() });
const approvedRelease = submissionFacts.omit({ controlsRevision: true, revision: true, feedback: true })
  .extend({ id, approved: z.literal(true) });
const approvedDetail = z.strictObject({ operator: approvedSummary, catalog: catalogSchema, releases: z.array(approvedRelease).min(1) });
export type CatalogDetail = ManagementDetail | z.infer<typeof approvedDetail>;
export const getCatalogOperator = (operatorId: string) => request(`/operators/${segment(operatorId)}`, z.union([approvedDetail, detailSchema]));
const submission = submissionFacts.extend({ releaseId: id, submissionRevision: z.number().int().nonnegative(),
  status: z.enum(['draft', 'pending', 'changes', 'approved']), published: z.boolean() });
const review = submissionFacts.extend({ id, operatorId: id, operatorRevision: revision, changes: z.array(z.string()), catalogUpdate: z.literal(true).optional(),
  catalogRemoved: z.literal(true).optional(),
  automaticReview: z.strictObject({ decision: z.enum(['approve', 'flag']), reason: z.string().min(1).max(2048),
    manager: z.string().max(320), at: z.string().datetime(), reviewerId: id, reviewerReleaseId: id, activityId: id }).optional(),
  status: z.enum(['pending', 'changes', 'approved']), publication: publicationSchema.nullable() });
export type SubmissionReview = z.infer<typeof review>;
type SubmissionPin = Pick<SubmissionReview, 'bundleDigest' | 'manifestDigest' | 'revision' | 'controlsRevision'>;
export const getPrivateSubmission = (id: string) => activityRequest(`/installations/${segment(id)}/submission`, submission);
export const submitPrivateRelease = (id: string, command: SubmissionPin & { releaseId: string; submissionRevision: number; description: string }) =>
  activityRequest(`/installations/${segment(id)}/submission`, z.strictObject({ revision }), command);
type GithubSubmissionPin = Pick<z.infer<typeof submission>, 'releaseId' | 'revision' | 'controlsRevision' | 'submissionRevision'>;
const githubCandidate = submissionFacts.omit({ controlsRevision: true, revision: true, valid: true, feedback: true })
  .extend({ source: z.literal('github-release'), repositoryUrl: z.string().min(1).max(2048), fingerprint: digest });
const commit = z.string().regex(/^[a-f0-9]{40}$/);
const catalogUpdateCandidate = githubCandidate.extend({ id, applicationId: id, repositoryId: revision, githubReleaseId: revision,
  workflowId: revision, workflowRef: z.string().min(1).max(512), sourceCommit: commit, compilerCommit: commit,
  publishedAt: z.string().datetime(), runId: revision, runAttempt: revision, artifactDigest: digest, changes: z.array(z.string()) });
export type CatalogUpdateCandidate = z.infer<typeof catalogUpdateCandidate>;
export type CatalogUpdatePin = Pick<GithubSubmissionPin, 'releaseId' | 'revision' | 'controlsRevision'>;
export const checkCatalogUpdate = (operatorId: string, pin: CatalogUpdatePin, signal: AbortSignal) =>
  request(`/operators/${segment(operatorId)}/catalog-update`, z.strictObject({ candidate: catalogUpdateCandidate.nullable() }),
    { ...pin, action: 'check' }, signal);
export const assessCatalogUpdate = (operatorId: string, pin: CatalogUpdatePin, candidate: CatalogUpdateCandidate, signal: AbortSignal) =>
  request(`/operators/${segment(operatorId)}/catalog-update`, z.strictObject({
    fingerprint: z.literal(candidate.fingerprint), bundleDigest: z.literal(candidate.bundleDigest), sourceCommit: z.literal(candidate.sourceCommit),
    modulesChecked: revision.max(128), recommendation: z.enum(['hold', 'review', 'low-risk']),
    signals: z.array(z.enum(['dynamic-code', 'encoded-data', 'hidden-text', 'network'])).max(4),
    addedPermissions: z.array(z.string()), addedCapabilities: z.array(z.string()), addedDestinations: z.array(z.string()), addedSetup: z.array(z.string()),
  }), { ...pin, action: 'assess', fingerprint: candidate.fingerprint }, signal);
export type CatalogAssessment = Awaited<ReturnType<typeof assessCatalogUpdate>>;
export const approveCatalogUpdate = (operatorId: string, pin: CatalogUpdatePin, candidate: CatalogUpdateCandidate) =>
  request(`/operators/${segment(operatorId)}/catalog-update`, z.strictObject({ releaseId: z.literal(candidate.id), fingerprint: z.literal(candidate.fingerprint) }),
    { ...pin, action: 'approve', fingerprint: candidate.fingerprint });
export const checkGithubSubmission = (id: string, pin: GithubSubmissionPin) =>
  activityRequest(`/installations/${segment(id)}/submission/github`, z.strictObject({ candidate: githubCandidate.nullable() }), { ...pin, action: 'check' });
export const submitGithubSubmission = (id: string, command: GithubSubmissionPin & { fingerprint: string; description: string }) =>
  activityRequest(`/installations/${segment(id)}/submission/github`, z.strictObject({ revision: z.literal(1) }), { ...command, action: 'submit' });
export const listSubmissions = (cursor: string | null) => request(`/submissions${cursor ? `?cursor=${segment(cursor)}` : ''}`,
  z.strictObject({ items: z.array(review).max(5), cursor: id.nullable() }));
const submissionSummary = review.pick({ id: true, operatorId: true, name: true, version: true, source: true,
  description: true, status: true }).extend({ published: z.boolean(), update: z.boolean() });
const submissionGroup = submissionSummary.extend({ versions: revision, live: z.string().max(256).nullable() });
const queueCount = z.number().int().nonnegative();
export type SubmissionSummary = z.infer<typeof submissionSummary>;
export type SubmissionGroup = z.infer<typeof submissionGroup>;
export type SubmissionFilter = 'all' | 'pending' | 'approved';
export const listSubmissionGroups = (filter: SubmissionFilter, query: string, cursor: string | null) =>
  request(`/submissions?${new URLSearchParams({ view: 'operators', filter, query, ...(cursor && { cursor }) })}`,
    z.strictObject({ items: z.array(submissionGroup).max(5), cursor: id.nullable(),
      totals: z.strictObject({ all: queueCount, pending: queueCount, approved: queueCount }) }));
export const listSubmissionHistory = (operatorId: string, exclude: string, cursor: string | null) =>
  request(`/submissions?${new URLSearchParams({ view: 'history', operatorId, exclude, ...(cursor && { cursor }) })}`,
    z.strictObject({ items: z.array(submissionSummary).max(5).refine(items => items.every(item => item.operatorId === operatorId && item.id !== exclude)), cursor: id.nullable() }));
export const getSubmissionReview = async ({ operatorId, id }: Pick<SubmissionSummary, 'operatorId' | 'id'>) => {
  const page = await request(`/submissions?${new URLSearchParams({ view: 'release', operatorId, id })}`,
    z.strictObject({ items: z.tuple([review]), cursor: z.null() }));
  const item = page.items[0];
  if (item.id !== id || item.operatorId !== operatorId) throw new Error('Review changed');
  return item;
};
export const reviewSubmission = (id: string, command: SubmissionPin & ({ decision: 'approve' } | { decision: 'changes'; feedback: string })) =>
  request(`/submissions/${segment(id)}`, z.strictObject({ revision }), command);
const catalogCard = z.strictObject({ operatorId: id, releaseId: id, revision, controlsRevision: revision, publicationRevision: revision,
  update: catalogUpdate.optional(),
  name: z.string().max(256), packageName: z.string().max(256).optional(), description: z.string().max(4096), version: z.string().max(256), bundleDigest: digest,
  repositoryUrl: z.string().max(2048), permissions: z.array(z.string()), destinations: z.array(z.string()), setup: z.array(z.string()),
  limits: z.strictObject({ automatic: z.boolean(), sourceResponseBytes: revision, operationLimit: revision, inferenceRequestBytes: revision.optional() }),
  installed: z.strictObject({ id, revision, releaseId: z.union([id, z.literal('')]), version: z.string().max(256), permissions: z.array(z.string()) }).nullable() });
export type CatalogCard = z.infer<typeof catalogCard>;
const catalogPage = z.strictObject({ items: z.array(catalogCard).max(5), cursor: id.nullable(), total: z.number().int().nonnegative(),
  updateCount: revision.optional() });
export const listPublishedReleases = (search: string, cursor: string | null, release: string | null) => {
  const params = new URLSearchParams(release ? { release } : { ...(search && { search }), ...(cursor && { cursor }) });
  return activityRequest(`/catalog${params.size ? `?${params}` : ''}`, catalogPage);
};
export const listCatalogUpdates = (cursor: string | null) =>
  activityRequest(`/catalog?updates=1${cursor ? `&cursor=${segment(cursor)}` : ''}`, catalogPage);
export const updateCatalogRelease = (item: CatalogCard) => {
  const { installed, update, operatorId, releaseId, revision, controlsRevision, publicationRevision } = item;
  if (!installed || !update || update.fromReleaseId !== installed.releaseId || update.releaseId !== releaseId
    || update.version !== item.version || installed.releaseId === releaseId) throw new Error('Refresh the Catalog');
  return activityRequest(`/catalog/${segment(releaseId)}/activate`, z.strictObject({ id: z.literal(installed.id),
    operatorId: z.literal(operatorId), releaseId: z.literal(releaseId), revision: z.literal(installed.revision + 1), enabled: z.literal(false) }),
  { operatorId, revision, controlsRevision, publicationRevision, replace: { id: installed.id, revision: installed.revision, reviewed: true,
    updateFrom: { releaseId: installed.releaseId, publicationRevision: update.fromPublicationRevision } } });
};
export const activateCatalogRelease = (releaseId: string, command: Pick<CatalogCard, 'operatorId' | 'revision' | 'controlsRevision' | 'publicationRevision'>
  & { replace?: { id: string; revision: number; reviewed: true } }) => activityRequest(`/catalog/${segment(releaseId)}/activate`,
    z.strictObject({ id, revision, enabled: z.literal(false) }), command);
export const listOperatorInstallations = (cursor: string | null = null, focus?: string) => activityRequest(
  `/installations${focus ? `?focus=${segment(focus)}` : cursor ? `?cursor=${segment(cursor)}` : ''}`,
  z.strictObject({ items: z.array(installedOperatorSchema).max(5), cursor: id.nullable(), updateCount: revision.optional(),
    canImportGithub: z.boolean().optional(), canImportLocal: z.boolean().optional() }));
const privateImportSchema = z.strictObject({ id, name: z.string().max(256), version: z.string().max(256),
  trust: z.literal('local-build'), requestedCapabilities: z.array(z.string().max(128)).max(5) });
const githubImportSchema = privateImportSchema.extend({ trust: z.literal('github-release'), repositoryUrl: z.string().max(2048) });
export const importPrivateGithub = (repositoryUrl: string, signal: AbortSignal, installationName?: string) =>
  baseFetch<z.infer<typeof githubImportSchema>>(new URL('/api/operator-activities/packages/github', window.location.origin).href,
    { method: 'POST', body: JSON.stringify({ repositoryUrl, installationName }), signal }, { credentials: 'same-origin', schema: githubImportSchema });
export const installPrivatePackage = (files: File[], signal: AbortSignal, installationName?: string) => {
  const zip = files.length === 1 && files[0].name.toLowerCase().endsWith('.zip');
  const form = new FormData();
  if (!zip) for (const file of files) form.append(file.name, file, file.name);
  return baseFetch<z.infer<typeof privateImportSchema>>(new URL('/api/operator-activities/packages', window.location.origin).href,
    { method: 'POST', signal, body: zip ? files[0] : form, headers: {
      ...(zip && { 'Content-Type': 'application/zip' }),
      ...(installationName && { 'X-Operator-Installation-Name': encodeURIComponent(installationName) }),
    } },
    { credentials: 'same-origin', schema: privateImportSchema });
};
const personalUpdate = z.strictObject({ revision, enabled: z.boolean() });
export const getPersonalSettings = (installationId: string) => activityRequest(`/installations/${segment(installationId)}/settings`,
  z.strictObject({ revision, configuration: z.record(z.string(), z.json()) }));
export const savePersonalSettings = (installationId: string, revision: number, configuration: Record<string, unknown>) =>
  activityRequest(`/installations/${segment(installationId)}/configure`, personalUpdate, { revision, configuration });
export const enablePersonalInstallation = (installationId: string, revision: number, enabled: boolean) =>
  activityRequest(`/installations/${segment(installationId)}/enable`, personalUpdate, { revision, enabled });
export const renamePersonalInstallation = (item: InstalledOperator, installationName: string) =>
  activityRequest(`/installations/${segment(item.id)}/rename`, z.strictObject({ id: z.literal(item.id),
    revision: z.literal(item.revision), installationName: z.literal(installationName) }),
  { revision: item.revision, expectedName: item.installationName, installationName });
function removeFromInventory(item: InstalledOperator, action: 'remove' | 'dismiss') {
  return activityRequest(`/installations/${segment(item.id)}/${action}`, z.strictObject({ id: z.literal(item.id), removed: z.literal(true) }),
    { revision: item.revision, expectedName: item.installationName, confirmed: true });
}
export const removePersonalInstallation = (item: InstalledOperator) => removeFromInventory(item, 'remove');
export const dismissSharedInstallation = (item: InstalledOperator) => removeFromInventory(item, 'dismiss');
export const getInstallationActivityPreview = (installationId: string) => activityRequest(`/installations/${segment(installationId)}/preview`,
  z.object({ name: z.string(), description: z.string().optional(), version: z.string(), revision, guidedAssessment: z.boolean(),
    guidedMode: z.enum(['repository', 'legacy-pull-request']).nullable(), configuredRepository: z.string().max(201).optional(),
    inputSchema: z.record(z.string(), z.json()).optional(), application: applicationDefinitionSchema.nullable().optional() }));
export const prepareInstallationActivity = (installationId: string, invocation: unknown, revision: number) => activityRequest('',
  z.object({ activityId: id, startCapability: z.string().min(43).max(128), startExpiresAt: z.number() }),
  { installationId, invocation, revision });
export const startInstallationActivity = (activityId: string, capability: string) =>
  activityRequest(`/${segment(activityId)}/start`, z.object({ ok: z.literal(true) }), { capability });
const activityDetailSchema = operatorActivitySummarySchema.strip().safeExtend({ checkpoint: z.unknown(), result: z.unknown(),
  authFailure: safePiAuthFailureSchema.optional(), inferenceSelection: inferenceSelectionSchema.optional(), sdkCleanupReleased: z.boolean().optional() })
  .refine(validCleanupRelease, 'Unconfirmed SDK release');
export const getOwnedActivity = (activityId: string) => activityRequest(`/${segment(activityId)}`, activityDetailSchema);
export const cancelOwnedActivity = (activityId: string) => activityRequest(`/${segment(activityId)}/cancel`, operatorActivitySummarySchema.strip(), {});
export const continueOwnedActivity = (activityId: string) => activityRequest(`/${segment(activityId)}/continue`, z.object({ ok: z.literal(true) }), {});
