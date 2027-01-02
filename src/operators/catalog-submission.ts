import { createHash } from 'node:crypto';
import type { VerifiedHumanAccessClaims } from '../lib/jwt';
import type { ManagementControls, ManagementPolicy, ManagementRelease, OperatorSourceId } from './registry';
import { LOCAL_PACKAGE_ENDPOINT } from './private-package';
import { parsePinnedOperatorManifest, validateDispatcherManifest, type OperatorManifest } from './distribution';
import { sourceRestriction, type OperatorSourceLimits } from './policy';

export interface SubmissionSource {
  repositoryId: OperatorSourceId; repositoryUrl: string; sourceRevision: number;
  approvedWorkflow: { id: number; ref: string } | null;
}
export interface SubmissionActor { platformAdmin: boolean; human: VerifiedHumanAccessClaims }
interface VersionFence { revision: number; controlsRevision: number; bundleDigest: string; manifestDigest: string }
export interface SubmissionCommand extends VersionFence {
  installationId: string; releaseId: string; submissionRevision: number; description: string;
}
export type GithubSubmissionCommand = Pick<SubmissionCommand, 'installationId' | 'revision' | 'controlsRevision' | 'releaseId' | 'submissionRevision'>
  & ({ action: 'check' } | { action: 'submit'; fingerprint: string; description: string });
export type ReviewCommand = VersionFence & { id: string } & (
  { decision: 'changes'; feedback: string } | { decision: 'approve' }
);
export interface SubmissionFacts {
  name: string; version: string; bundleDigest: string; manifestDigest: string; description: string;
  source: 'local-build' | 'github-release'; repositoryUrl: string | null;
  permissions: string[]; capabilities: string[]; destinations: string[]; setup: string[];
}
export interface SubmissionRecord {
  id: string; revision: number; operatorId: string; status: 'pending' | 'changes' | 'approved';
  source: SubmissionSource; originalId: string; originalReleaseId: string; fingerprint: string;
  /** Acquired directly into an existing approved Catalog definition by an administrator. */
  catalogUpdate?: true;
  /** Follow-up reviews belong to this private pin, not a later delegated replacement. */
  baseReleaseId?: string;
  facts: SubmissionFacts; changes: string[]; feedback?: string;
  approval?: { policy: ManagementPolicy; fingerprint: string };
}

export const packageHash = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
/** Bind only immutable package inputs. Neither a private installation nor its authority is part of review. */
export function packageFingerprint(source: SubmissionSource, release: ManagementRelease, manifest: string) {
  const { repositoryId, repositoryUrl, sourceRevision, approvedWorkflow } = source;
  return packageHash(JSON.stringify([repositoryId, repositoryUrl, sourceRevision, approvedWorkflow, release, manifest]));
}
export function packageSource(source: SubmissionSource): SubmissionSource {
  const { repositoryId, repositoryUrl, sourceRevision, approvedWorkflow } = source;
  return { repositoryId, repositoryUrl, sourceRevision, approvedWorkflow };
}
export function catalogPermissions(manifest: OperatorManifest, limits: OperatorSourceLimits): string[] {
  const actions: string[] = [];
  if (manifest.requiredCapabilities.includes('fetch')) {
    if (limits.githubRead) actions.push(manifest.application?.githubWriteRepositoriesPath ? 'GitHub write' : 'GitHub read');
    if (limits.httpHosts.length) actions.push('HTTP requests');
  }
  if (manifest.requiredCapabilities.includes('inference')) actions.push('Inference');
  if (manifest.requiredCapabilities.includes('storage')) actions.push('Scoped R2 storage (read and write)');
  if (manifest.requiredCapabilities.includes('catalog-review')) actions.push('Approve or flag Catalog submissions (delegated schedule only)');
  return [...actions, ...manifest.requiredCapabilities.filter(value => value.startsWith('mcp:'))];
}
export function packageAccess(manifest: OperatorManifest, limits: OperatorSourceLimits) {
  const schema = manifest.application?.configurationSchema;
  const required = Array.isArray(schema?.required) ? schema.required.filter((value): value is string => typeof value === 'string') : [];
  return { permissions: catalogPermissions(manifest, limits),
    destinations: manifest.requiredCapabilities.includes('fetch') ? [...(limits.githubRead ? ['api.github.com'] : []), ...limits.httpHosts] : [],
    setup: required.length ? required : schema ? ['Configuration review'] : [] };
}

export function submittedPackage(source: SubmissionSource, release: ManagementRelease, manifestJson: string,
  controls: ManagementControls, description: string): SubmissionFacts | null {
  const limits = controls.capabilityLimits?.curated;
  if (!limits || !controls.permissions || !release.approved || release.applicationVersion !== 3
    || release.repositoryId !== source.repositoryId || release.sourceRevision !== source.sourceRevision
    || !/^[a-f0-9]{40}$/.test(release.provenance.compilerCommit ?? '')
    || !release.requestedCapabilities.every(name => controls.ceiling.capabilities.includes(name))) return null;
  const local = typeof source.repositoryId === 'string';
  if (local ? source.repositoryUrl !== LOCAL_PACKAGE_ENDPOINT || source.approvedWorkflow !== null
      || !('origin' in release.provenance) || release.provenance.origin !== 'local-build'
      || !controls.localCompilerCommit || controls.localCompilerCommit !== release.provenance.compilerCommit
    : !source.approvedWorkflow || !release.githubReleaseId || source.approvedWorkflow.id !== release.provenance.workflowId
      || source.approvedWorkflow.ref !== release.provenance.workflowRef) return null;
  try {
    const manifest = parsePinnedOperatorManifest(manifestJson, source.repositoryUrl);
    validateDispatcherManifest(manifest);
    if (manifest.artifact.sha256 !== release.bundleDigest
      || JSON.stringify(manifest.requiredCapabilities) !== JSON.stringify(release.requestedCapabilities)
      || sourceRestriction(limits, release.requestedCapabilities, !!manifest.application?.githubWriteRepositoriesPath)) return null;
    return { name: manifest.name, version: release.tagName ?? `GitHub release #${release.githubReleaseId}`,
      bundleDigest: release.bundleDigest, manifestDigest: release.manifestDigest, description,
      source: local ? 'local-build' : 'github-release', repositoryUrl: local ? null : source.repositoryUrl,
      capabilities: release.requestedCapabilities, ...packageAccess(manifest, limits) };
  } catch { return null; }
}

export function submissionChanges(previous: SubmissionFacts | undefined, current: SubmissionFacts): string[] {
  if (!previous) return ['First submission'];
  const labels: Record<keyof SubmissionFacts, string> = { name: 'Name', version: 'Version', bundleDigest: 'Build',
    manifestDigest: 'Manifest', description: 'Description', source: 'Origin', repositoryUrl: 'Repository',
    capabilities: 'Capabilities', permissions: 'Permissions', destinations: 'Destinations', setup: 'Setup' };
  return (Object.keys(labels) as Array<keyof SubmissionFacts>).flatMap(key => {
    const before = previous[key], after = current[key];
    if (JSON.stringify(before) === JSON.stringify(after)) return [];
    if (Array.isArray(before) && Array.isArray(after)) {
      return [...after.filter(item => !before.includes(item)).map(item => `${labels[key]} added: ${item}`),
        ...before.filter(item => !after.includes(item)).map(item => `${labels[key]} removed: ${item}`)];
    }
    return [labels[key]];
  });
}
