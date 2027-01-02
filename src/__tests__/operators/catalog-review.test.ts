/// <reference types="@cloudflare/vitest-plugin/types" />
import { env, runInDurableObject } from 'cloudflare:test';
import { expect, it } from 'vitest';
import { compileOperatorPackage } from '../../../scripts/operator-package/compiler.mjs';
import { parseOperatorManifest } from '../../operators/distribution';
import { operatorOwnerKey } from '../../operators/browser-activity';
import { OperatorRegistry, type ManagementRelease, type OperatorRegistryResult } from '../../operators/registry';
import type { RuntimeApplicationStateBinding } from '../../operators/application-workflow';
import type { PrivateGithubPackage } from '../../operators/github-release-management';
import type { Env } from '../../types';
import { createMockKV } from '../helpers/mock-kv';
import { releaseBriefPackage } from './fixtures/release-brief';

const person = (name: string) => ({ email: `${name}@example.test`, subject: name, groups: [], audiences: ['test'],
  issuer: 'https://test.cloudflareaccess.com', issuedAt: 1, expiresAt: Math.floor(Date.now() / 1000) + 3600 });
const manager = person('manager'), creator = person('creator'), admin = { platformAdmin: true, human: person('admin') };
const everyone = { mode: 'everyone' as const, users: [], groups: [] };
const grant = { users: [manager.email], groups: [] };
const policy = { capabilities: ['catalog-review', 'inference'], resourceProfileId: null };
const limits = { automatic: true, inference: true, githubRead: false, githubWrite: false, r2: false, portalTools: [], httpHosts: [] };
const configuration = JSON.stringify({ repository: 'fixture/repo', automatic: true, every: 900 });
function value<T>(result: OperatorRegistryResult<T>): T {
  if (!result.ok) throw Error(result.reason);
  return result.value;
}

// Existing inert test package only. No Loader, alarm, upstream connections or real submissions.
async function build(id: string, repositoryId: number, version: number, requiredCapabilities: string[] = []): Promise<PrivateGithubPackage> {
  const input = releaseBriefPackage();
  const sourceCommit = String(version).repeat(40);
  input.manifest.id = id;
  input.manifest.requiredCapabilities = requiredCapabilities;
  input.provenance.repositoryId = repositoryId;
  input.provenance.sourceCommit = input.bundle.sourceCommit = sourceCommit;
  const { files, bundleDigest, manifestDigest } = await compileOperatorPackage(input);
  const manifest = parseOperatorManifest(new TextDecoder().decode(files.get('operator-manifest.json')), 'https://github.com/');
  const release: ManagementRelease = { id: `release-${version}`, operatorId: id, repositoryId, sourceRevision: 1,
    bundleDigest, manifestDigest, requestedCapabilities: requiredCapabilities, approved: false, interfaceVersion: 1,
    applicationVersion: 3, sourceCommit, coreVersion: '1', intentVersion: '1', githubReleaseId: version, tagName: `v${version}`,
    publishedAt: `2026-10-0${version}T10:00:00Z`, assets: [{ id: version, name: 'operator-bundle.json', digest: bundleDigest }],
    provenance: { workflowId: 9, workflowRef: 'refs/heads/main', compilerCommit: 'c'.repeat(40), runId: version,
      runAttempt: 1, artifactId: version, artifactDigest: 'a'.repeat(64) } };
  return { origin: 'github-release', repositoryUrl: `https://github.com/fixture/repo-${repositoryId}`,
    approvedWorkflow: { id: 9, ref: 'refs/heads/main' }, manifestJson: JSON.stringify(manifest),
    bundleBytes: files.get('operator-bundle.json')!, release };
}

async function setup(state: DurableObjectState) {
  const kv = createMockKV();
  kv._set(`user:${manager.email}`, { role: 'user', subscriptionTier: 'standard' });
  const registry = new OperatorRegistry(state, { ENTERPRISE_MODE: 'active', KV: kv, ENCRYPTION_KEY: btoa('k'.repeat(32)) } as unknown as Env);
  const actor = { email: admin.human.email, expiresAt: admin.human.expiresAt * 1000 };
  value(await registry.setManagementControls({ revision: 0, managers: grant, ceiling: { capabilities: policy.capabilities, resourceProfileIds: [] },
    permissions: { use: everyone, schedule: everyone, createPrivate: everyone, manageShared: { ...grant, mode: 'selected' } },
    capabilityLimits: { curated: limits, private: limits } }, actor));
  const candidate = await build('fixture', 9, 3, policy.capabilities);
  const authority = { controlsRevision: 1, expiresAt: actor.expiresAt, operatorRevision: 1 };
  const { id } = value(await registry.registerManagement({ profile: 'dispatcher', realm: 'internal', managers: grant,
    invokers: grant, policy, githubPat: 'fixture-only', approvedWorkflow: candidate.approvedWorkflow,
    repositoryUrl: candidate.repositoryUrl, repositoryId: 9 }, authority));
  const release = { ...candidate.release, operatorId: id };
  value(await registry.replaceManagementReleases(id, authority, [{ ...candidate, release }]));
  authority.operatorRevision++;
  const shared = value(await registry.createManagementInstallation(id, 'test', policy, authority, configuration));
  value(await registry.promoteManagementInstallation(shared.id, release.id, 1, authority));
  value(await registry.setManagementInstallationEnabled(shared.id, true, 2, authority));
  value(await registry.setCatalogPublication(id, { revision: 2, controlsRevision: 1, publicationRevision: 0,
    releaseId: release.id, audience: everyone, bundleDigest: release.bundleDigest, manifestDigest: release.manifestDigest }, admin));
  const ownerKey = await operatorOwnerKey(manager);
  const copy = value(await registry.createPersonalInstallation({ operatorId: id, releaseId: release.id, revision: 2,
    controlsRevision: 1, publicationRevision: 1, human: manager }));
  const personal = { ...authority, operatorRevision: 3 };
  value(await registry.configurePersonalInstallation(copy.id, manager, 1, configuration, personal));
  value(await registry.setManagementInstallationEnabled(copy.id, true, 2, personal, ownerKey));
  const binding: RuntimeApplicationStateBinding = { principal: 'operator', human: manager, ownerKey, sourceId: '9', sourceRepositoryId: 9,
    operatorId: id, installationId: copy.id, generation: 1, releaseId: release.id, bundleDigest: release.bundleDigest,
    activityId: `timer-${'f'.repeat(64)}`, intentDigest: 'e'.repeat(64), deliveryToken: 'delivery', deadline: manager.expiresAt * 1000,
    installationRevision: 3, operatorRevision: 3, controlsRevision: 1, delegation: { version: 1, routingGroups: [], catalogReview: true } };
  value(await registry.admitManagement({ installationId: copy.id, expectedInstallationRevision: 3, expectedOperatorRevision: 3,
    expectedControlsRevision: 1, activityId: binding.activityId, intentDigest: binding.intentDigest, deadline: binding.deadline }, ownerKey));
  async function submit(name: string, repository: number, human = creator) {
    const source = await build(name, repository, 1);
    const item = value(await registry.installPrivatePackage({ candidate: source, human, revision: 1, routes: [], installationName: name }));
    value(await registry.configurePersonalInstallation(item.id, human, 1, configuration, { ...authority, operatorRevision: 1 }));
    const pin = { installationId: item.id, revision: 2, releaseId: item.releaseId!, controlsRevision: 1 };
    value(await registry.submitPrivateRelease({ ...pin, submissionRevision: 0, description: 'Submitted package',
      bundleDigest: source.release.bundleDigest, manifestDigest: source.release.manifestDigest }, human));
    return pin;
  }
  async function pending() {
    const result = await registry.applyCatalogReview(binding, { operation: 'pending', cursor: null }, []);
    if (!('items' in result)) throw Error('Review unavailable');
    return result.items;
  }
  return { binding, registry, authority, submit, pending, list: async () => (await registry.listSubmissions(null, admin))!.items,
    loseBundle: (digest: string) => state.storage.sql.exec('DELETE FROM operator_bytes WHERE digest=?', digest) };
}
function fixture(check: (f: Awaited<ReturnType<typeof setup>>) => Promise<void>) {
  const namespace = (env as unknown as { OPERATOR_REGISTRY: DurableObjectNamespace }).OPERATOR_REGISTRY;
  return runInDurableObject(namespace.get(namespace.newUniqueId()), async (_, state) => check(await setup(state)));
}

it('approves one verified version once without publication and leaves an update for an administrator', () => fixture(async f => {
  const { registry, binding } = f;
  const original = await f.submit('other', 11);
  const [candidate] = await f.pending();
  expect(candidate).toMatchObject({ version: 'v1', changes: ['First submission'], valid: true });
  expect(JSON.stringify(candidate)).not.toContain(creator.email);
  expect(JSON.stringify(candidate)).not.toContain(original.installationId);
  expect((await f.list())[0].status).toBe('pending');
  const approve = () => registry.applyCatalogReview(binding, { operation: 'decide', pin: candidate.pin,
    decision: 'approve', reason: 'Verified exact release.' }, []);
  expect(await Promise.all([approve(), approve()])).toEqual(expect.arrayContaining([{ status: 'approved', revision: 2 }, { status: 'conflict' }]));
  const [approved] = await f.list();
  expect(approved).toMatchObject({ status: 'approved', publication: null, automaticReview: { manager: manager.email,
    activityId: binding.activityId, reviewerReleaseId: binding.releaseId, decision: 'approve', reason: 'Verified exact release.' } });
  expect(await registry.getManagementInstallations(approved.operatorId)).toEqual([]);
  const next = await build('other', 11, 2);
  const base = { ...original, submissionRevision: 2 };
  const check = value(await registry.githubSubmission({ ...base, action: 'check' }, creator, next));
  if (!('candidate' in check) || !check.candidate) throw Error('No update');
  value(await registry.githubSubmission({ ...base, action: 'submit', fingerprint: check.candidate.fingerprint, description: 'Update' }, creator, next));
  const [update] = await f.pending();
  expect(update.version).toBe('v2');
  expect(update.changes).toContain('Build');
  const flag = { operation: 'decide', decision: 'flag', pin: update.pin, reason: 'Inspect the new build.' } as const;
  expect(await registry.applyCatalogReview(binding, flag, [])).toEqual({ status: 'flagged', revision: 2 });
  expect(await registry.applyCatalogReview(binding, { ...flag, decision: 'approve' }, [])).toEqual({ status: 'conflict' });
  expect(await f.pending()).toEqual([]);
  const flagged = (await f.list()).find(item => item.id === update.pin.id)!;
  expect(flagged).toMatchObject({ status: 'pending', revision: 2, publication: null, automaticReview: { decision: 'flag', reason: flag.reason } });
  expect((await registry.reviewSubmission({ ...update.pin, decision: 'approve' }, admin)).ok).toBe(false);
  expect((await registry.reviewSubmission({ ...update.pin, revision: 2, decision: 'changes', feedback: 'Explain version two.' }, admin)).ok).toBe(true);
}));

it('cannot approve lost package bytes or override a competing human decision', () => fixture(async f => {
  await f.submit('eligible', 19);
  const [{ pin }] = await f.pending();
  const decide = { operation: 'decide', decision: 'approve', pin, reason: 'Reviewed version.' } as const;
  f.loseBundle(pin.bundleDigest);
  expect(await f.registry.applyCatalogReview(f.binding, decide, [])).toEqual({ status: 'conflict' });
  const [unverified] = await f.pending();
  expect(unverified.valid).toBe(false);
  expect(await f.registry.applyCatalogReview(f.binding, { ...decide, pin: unverified.pin }, [])).toEqual({ status: 'conflict' });
  value(await f.registry.reviewSubmission({ ...pin, decision: 'changes', feedback: 'Resubmit verified bytes.' }, admin));
  expect(await f.registry.applyCatalogReview(f.binding, { ...decide, pin: unverified.pin, decision: 'flag' }, [])).toEqual({ status: 'conflict' });
  expect(await f.list()).toMatchObject([{ status: 'changes', feedback: 'Resubmit verified bytes.', publication: null }]);
}));

it('refuses self review, stale pins, missing consent and revoked authority', () => fixture(async f => {
  const { registry, binding } = f;
  await f.submit('fixture', 17);
  await f.submit('same-source', 9);
  await f.submit('own', 18, manager);
  expect(await f.pending()).toEqual([]);
  await f.submit('eligible', 19);
  const [{ pin }] = await f.pending();
  const command = { operation: 'decide', decision: 'approve', pin, reason: 'Reviewed version.' } as const;
  for (const patch of [{ revision: 2 }, { bundleDigest: 'b'.repeat(64) }, { manifestDigest: 'd'.repeat(64) },
    { fingerprint: '0'.repeat(64) }, { controlsRevision: 3 }, { id: (await f.list()).find(item => item.id !== pin.id)!.id }]) {
    expect(await registry.applyCatalogReview(binding, { ...command, pin: { ...pin, ...patch } }, [])).toEqual({ status: 'conflict' });
  }
  for (const patch of [{ delegation: undefined }, { delegation: { version: 1 as const, routingGroups: [] } },
    { ownerKey: 'a'.repeat(64) }, { deadline: 1 }, { activityId: 'manual' }, { installationRevision: 4 }]) {
    expect(await registry.applyCatalogReview({ ...binding, ...patch }, command, [])).toEqual({ status: 'denied' });
  }
  expect((await registry.reviewSubmission({ ...pin, decision: 'approve' }, { platformAdmin: false, human: manager })).ok).toBe(false);
  expect(await registry.listSubmissions(null, { platformAdmin: false, human: manager })).toBeNull();
  value(await registry.setManagementGrants(binding.operatorId, { users: [], groups: [] }, grant, f.authority));
  expect(await registry.applyCatalogReview(binding, command, [])).toEqual({ status: 'denied' });
  expect((await f.list()).every(item => item.status === 'pending' && !item.automaticReview)).toBe(true);
}));
