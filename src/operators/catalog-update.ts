import { sameApplicationValue } from './application-workflow';
import type { CatalogAssessment } from './catalog-update-safety';
import { packageFingerprint, packageHash, submittedPackage, submissionChanges,
  type SubmissionFacts, type SubmissionRecord, type SubmissionSource } from './catalog-submission';
import { parsePinnedOperatorManifest } from './distribution';
import type { PrivateGithubPackage } from './github-release-management';
import type { ManagementControls, ManagementPolicy, ManagementRelease, OperatorRegistryResult } from './registry';

export interface CatalogUpdatePin { releaseId: string; revision: number; controlsRevision: number }
export type CatalogUpdateCommand = CatalogUpdatePin & ({ action: 'check' } | { action: 'assess' | 'approve'; fingerprint: string });
export interface CatalogUpdateCandidate extends SubmissionFacts {
  id: string; fingerprint: string; changes: string[]; applicationId: string; repositoryId: number;
  githubReleaseId: number; publishedAt: string; sourceCommit: string; workflowId: number; workflowRef: string;
  compilerCommit: string; runId: number; runAttempt: number; artifactDigest: string;
}
export type CatalogUpdateResult = { candidate: CatalogUpdateCandidate | null } | CatalogAssessment | { releaseId: string; fingerprint: string };

/** Compare with the isolated approved copy, never a private installation or the audience's version. */
export function catalogUpdateCandidate(base: { source: SubmissionSource; record: SubmissionRecord; release: ManagementRelease; manifest: string },
  github: PrivateGithubPackage, pin: CatalogUpdatePin, controls: ManagementControls, policy: ManagementPolicy): OperatorRegistryResult<{
    candidate: CatalogUpdateCandidate; release: ManagementRelease; record: SubmissionRecord;
  } | null> {
  const { source, record, release: prior } = base;
  const { repositoryId, approvedWorkflow } = source;
  const { manifestJson, bundleBytes, release: acquired } = github;
  const { githubReleaseId, tagName, publishedAt, provenance, sourceCommit } = acquired;
  const manifest = parsePinnedOperatorManifest(manifestJson, source.repositoryUrl);
  if (!approvedWorkflow || typeof repositoryId !== 'number' || repositoryId !== acquired.repositoryId
    || github.repositoryUrl !== source.repositoryUrl || !sameApplicationValue(approvedWorkflow, github.approvedWorkflow)
    || manifest.id !== parsePinnedOperatorManifest(base.manifest, source.repositoryUrl).id
    || !githubReleaseId || !tagName || !publishedAt || !prior.publishedAt || 'origin' in provenance || !provenance.compilerCommit
    || packageHash(bundleBytes) !== acquired.bundleDigest) return { ok: false, reason: 'artifact-unapproved' };

  // Acquisition assigns temporary IDs. Bind both reads to the same immutable Catalog identity instead.
  const operatorId = record.operatorId;
  const id = `update-${packageHash(JSON.stringify([operatorId, repositoryId, githubReleaseId]))}`;
  const release = { ...acquired, operatorId, id, approved: true };
  if (packageFingerprint(source, { ...release, id: prior.id }, manifestJson) === record.approval?.fingerprint) {
    return { ok: true, value: null };
  }
  if (!(Date.parse(publishedAt) > Date.parse(prior.publishedAt))) return { ok: false, reason: 'revision-conflict' };
  const facts = submittedPackage(source, release, manifestJson, controls, manifest.description);
  if (!facts) return { ok: false, reason: 'artifact-unapproved' };
  const changes = submissionChanges(record.facts, facts);
  const fingerprint = packageFingerprint(source, release, manifestJson);
  const candidate: CatalogUpdateCandidate = { ...facts, id, changes, applicationId: manifest.id, repositoryId, githubReleaseId,
    publishedAt, sourceCommit, workflowId: provenance.workflowId, workflowRef: provenance.workflowRef,
    compilerCommit: provenance.compilerCommit, runId: provenance.runId, runAttempt: provenance.runAttempt,
    artifactDigest: provenance.artifactDigest,
    fingerprint: packageHash(JSON.stringify([pin.releaseId, pin.revision, pin.controlsRevision, record.approval?.fingerprint,
      fingerprint, facts, policy])) };
  // An administrator acquisition has no creator-side build. Its immutable source and approved copy are the same record.
  return { ok: true, value: { candidate, release, record: { id, operatorId, revision: 1, status: 'approved', catalogUpdate: true,
    originalId: operatorId, originalReleaseId: id, source, facts, changes, fingerprint, approval: { policy, fingerprint } } } };
}
