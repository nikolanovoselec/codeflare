/// <reference types="@cloudflare/vitest-plugin/types" />
import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { zipSync } from 'fflate';
import { compileOperatorPackage } from '../../../scripts/operator-package/compiler.mjs';
import { readPrivatePackage } from '../../operators/private-package';
import { OperatorRegistry, type ManagementControls } from '../../operators/registry';
import { operatorOwnerKey } from '../../operators/browser-activity';
import { releaseBriefPackage } from './fixtures/release-brief';
import type { Env } from '../../types';

const compiler = 'c'.repeat(40);
const url = 'https://app.example.test/api/operator-activities/packages';
const archive = (bytes: Uint8Array) => new Request(url, { method: 'POST', headers: { 'content-type': 'application/zip' }, body: bytes.slice() });
async function build(local = true) {
  const input = releaseBriefPackage();
  const { sourceCommit, compilerCommit } = input.provenance;
  return compileOperatorPackage({ ...input, provenance: local ? { origin: 'local', sourceCommit, compilerCommit } : input.provenance });
}
function direct(files: Map<string, Uint8Array>) {
  const body = new FormData();
  for (const [name, data] of files) body.append(name, new Blob([data.slice()]), name);
  return new Request(url, { method: 'POST', body });
}

describe('Private Dispatcher builds', () => {
  it('REQ-OPERATOR-220: the compiler supports local provenance without invented repository or workflow claims', async () => {
    const result = await build();
    expect(JSON.parse(new TextDecoder().decode(result.files.get('operator-provenance.json')))).toEqual({
      origin: 'local', sourceCommit: 'a'.repeat(40), compilerCommit: compiler,
      manifestDigest: result.manifestDigest, bundleDigest: result.bundleDigest,
    });
    const input = releaseBriefPackage();
    await expect(compileOperatorPackage({ ...input, provenance: { ...input.provenance, origin: 'local' } })).rejects.toThrow();
  });

  it.each([false, true])('REQ-OPERATOR-044: ZIP and direct assets verify identically without upgrading supplied origin claims (local=%s)', async local => {
    const result = await build(local);
    const uploaded = await readPrivatePackage(archive(zipSync(Object.fromEntries(result.files))), compiler);
    expect(uploaded).toEqual(await readPrivatePackage(direct(result.files), compiler));
    expect(uploaded).toMatchObject({ origin: 'local-build', manifestDigest: result.manifestDigest,
      bundleDigest: result.bundleDigest, compilerCommit: compiler, requestedCapabilities: ['fetch', 'inference'] });
    expect(uploaded).not.toHaveProperty('workflow');
    expect(uploaded).not.toHaveProperty('repositoryId');
    await expect(readPrivatePackage(direct(result.files), 'd'.repeat(40))).rejects.toThrow();
  });

  it('REQ-OPERATOR-044: duplicate direct assets and over-limit expanded files cannot enter the registry', async () => {
    const { files } = await build();
    const body = await direct(files).formData();
    const name = 'operator-manifest.json';
    body.append(name, new Blob([files.get(name)!.slice()]), name);
    await expect(readPrivatePackage(new Request(url, { method: 'POST', body }), compiler)).rejects.toThrow('Invalid private Operator package');
    const compressed = zipSync({ ...Object.fromEntries(files), [name]: new Uint8Array(300000) });
    const view = new DataView(compressed.buffer, compressed.byteOffset, compressed.length);
    const central = view.getUint32(compressed.length - 6, true);
    view.setUint32(central + 24, 1, true);
    view.setUint32(22, 1, true);
    await expect(readPrivatePackage(archive(compressed), compiler)).rejects.toThrow('Invalid private Operator package');
  });

  it.each(['traversal', 'extra', 'duplicate', 'symlink', 'oversize', 'crc', 'changed', 'hook', 'forged', 'missing', 'incompatible'])(
    'REQ-OPERATOR-044: private package intake rejects %s without reflecting package contents', async fault => {
      const { files } = await build(false);
      const input = Object.fromEntries(files);
      const manifest = 'operator-manifest.json', bundle = 'operator-bundle.json', provenance = 'operator-provenance.json';
      const json = (name: string) => JSON.parse(new TextDecoder().decode(input[name]));
      const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
      if (fault === 'traversal') { input[`../${manifest}`] = input[manifest]; delete input[manifest]; }
      if (fault === 'missing') delete input[provenance];
      if (fault === 'extra') input['install.sh'] = encode('PRIVATE_TEST');
      if (fault === 'oversize') input[manifest] = new Uint8Array(65537);
      if (fault === 'hook') input[manifest] = encode({ ...json(manifest), postinstall: 'PRIVATE_TEST' });
      if (fault === 'changed') input[bundle] = encode({ ...json(bundle), mainModule: 'PRIVATE_TEST.js' });
      if (fault === 'forged') input[provenance] = encode({ ...json(provenance), origin: 'github-release', verified: true });
      if (fault === 'incompatible') input[provenance] = encode({ ...json(provenance), sourceCommit: 'b'.repeat(40) });
      const bytes = zipSync(input, { level: 0 });
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
      const central = view.getUint32(bytes.length - 6, true);
      if (fault === 'symlink') view.setUint32(central + 38, 0xa1ff0000, true);
      if (fault === 'crc') bytes[30 + view.getUint16(26, true)] ^= 1;
      if (fault === 'duplicate') {
        const next = central + 46 + view.getUint16(central + 28, true);
        view.setUint32(next + 42, 0, true);
      }
      await expect(readPrivatePackage(archive(bytes), compiler)).rejects.toThrow('Invalid private Operator package');
    });

  it.each(['enterprise', 'onboarding'])('REQ-OPERATOR-043/045/046: reviews only the submitted local package, then separately publishes an isolated copy (%s)', async deployment => {
    const namespace = (env as unknown as { OPERATOR_REGISTRY: DurableObjectNamespace }).OPERATOR_REGISTRY;
    await runInDurableObject(namespace.get(namespace.newUniqueId()), async (_, state) => {
      const enterprise = deployment === 'enterprise';
      const registry = new OperatorRegistry(state, (enterprise ? { ENTERPRISE_MODE: 'active' }
        : { ONBOARDING_LANDING_PAGE: 'active', OAUTH_CLIENT_ID: 'app', OAUTH_JWT_SECRET: 'test-only' }) as Env);
      const identity = (name: string, id: number, groups: string[] = []) => ({ email: `${name}@example.test`, groups,
        subject: enterprise ? name : `github:${id}`, issuer: enterprise ? 'https://access.example.test' : 'https://github.com',
        audiences: [enterprise ? 'app' : 'onboarding:app'], issuedAt: 1, expiresAt: Math.floor(Date.now() / 1000) + 3600 });
      const human = identity('creator', 1), other = identity('second-creator', 2);
      const consumer = identity('consumer', 3, enterprise ? ['engineering'] : []);
      const admin = { platformAdmin: true, human: identity('admin', 4, consumer.groups) };
      const actor = { email: admin.human.email, expiresAt: admin.human.expiresAt * 1000 };
      const everyone = { mode: 'everyone' as const, users: [], groups: [] };
      const nobody = { ...everyone, mode: 'nobody' as const };
      const limits = { inference: true, githubRead: true, githubWrite: false, httpHosts: [], portalTools: [], r2: false, automatic: false };
      const controls = { revision: 0, managers: nobody, ceiling: { capabilities: ['fetch', 'inference'], resourceProfileIds: [] },
        localCompilerCommit: compiler, permissions: { use: everyone, schedule: nobody, manageShared: nobody,
          createPrivate: { mode: 'selected' as const, users: [human.email, other.email], groups: [] } },
        capabilityLimits: { private: limits, curated: limits } };
      await registry.setManagementControls(controls, actor);
      const candidate = await readPrivatePackage(archive(zipSync(Object.fromEntries((await build()).files))), compiler);
      expect((await registry.installPrivatePackage({ human: consumer, revision: 1, candidate, routes: [] })).ok).toBe(false);
      const installed = await registry.installPrivatePackage({ human, revision: 1, candidate, routes: [] });
      if (!installed.ok) throw new Error('Private install failed');
      const id = installed.value.id;
      await registry.configurePersonalInstallation(id, human, 1, '{"repository":"private/never-share"}',
        { operatorRevision: 1, controlsRevision: 1, expiresAt: actor.expiresAt });
      const pin = { releaseId: installed.value.releaseId!, bundleDigest: candidate.bundleDigest, manifestDigest: candidate.manifestDigest };
      const send = { ...pin, installationId: id, revision: 2, controlsRevision: 1, submissionRevision: 0, description: 'Report releases' };
      expect(await registry.privateSubmission(id, other)).toBeNull();
      expect((await registry.submitPrivateRelease(send, other)).ok).toBe(false);
      expect((await registry.submitPrivateRelease({ ...send, bundleDigest: 'a'.repeat(64) }, human)).ok).toBe(false);
      expect((await registry.submitPrivateRelease(send, human)).ok).toBe(true);
      expect((await registry.submitPrivateRelease(send, human)).ok).toBe(false);
      const list = async () => (await registry.listSubmissions(null, admin))!.items;
      const first = (await list())[0];
      expect(first).toMatchObject({ status: 'pending', revision: 1, source: 'local-build', valid: true, repositoryUrl: null,
        description: send.description, bundleDigest: candidate.bundleDigest, destinations: ['api.github.com'] });
      for (const secret of [id, human.email, await operatorOwnerKey(human), 'private/never-share', 'configurationJson', 'githubPatCiphertext']) {
        expect(JSON.stringify(first)).not.toContain(secret);
      }
      const decision = { id: first.id, controlsRevision: 1, revision: 1, bundleDigest: first.bundleDigest, manifestDigest: first.manifestDigest,
        decision: 'approve' as const };
      expect((await registry.reviewSubmission(decision, { ...admin, platformAdmin: false })).ok).toBe(false);
      expect((await registry.reviewSubmission({ ...decision, decision: 'changes', feedback: 'Describe the output' }, admin)).ok).toBe(true);
      expect((await registry.reviewSubmission(decision, admin)).ok).toBe(false);
      expect(await registry.privateSubmission(id, human)).toMatchObject({ status: 'changes', feedback: 'Describe the output', submissionRevision: 2 });
      expect((await registry.submitPrivateRelease({ ...send, submissionRevision: 2, description: 'List the new release tags' }, human)).ok).toBe(true);
      expect((await list())[0].changes).toContain('Description');
      const approve = { ...decision, revision: 3 };
      const competing = releaseBriefPackage();
      const next = await compileOperatorPackage({ ...competing, manifest: { ...competing.manifest, description: 'Different package metadata' },
        provenance: { origin: 'local', sourceCommit: competing.provenance.sourceCommit, compilerCommit: compiler } });
      const another = await readPrivatePackage(direct(next.files), compiler);
      const second = await registry.installPrivatePackage({ human: other, revision: 1, candidate: another, routes: [] });
      if (!second.ok) throw new Error('Second installation unavailable');
      expect((await registry.submitPrivateRelease({ ...send, installationId: second.value.id, revision: 1, releaseId: second.value.releaseId!,
        bundleDigest: another.bundleDigest, manifestDigest: another.manifestDigest }, other)).ok).toBe(true);
      expect((await registry.reviewSubmission({ ...approve, manifestDigest: another.manifestDigest }, admin)).ok).toBe(false);
      expect((await registry.reviewSubmission({ ...approve, controlsRevision: 2 }, admin)).ok).toBe(false);
      const decisions = await Promise.all([registry.reviewSubmission(approve, admin), registry.reviewSubmission(approve, admin)]);
      expect(decisions.filter(result => result.ok)).toHaveLength(1);
      const reviewed = await list();
      const approved = reviewed.find(item => item.id === first.id)!;
      expect(reviewed.find(item => item.id !== first.id)).toMatchObject({ status: 'pending', publication: null, manifestDigest: another.manifestDigest });
      expect(approved).toMatchObject({ status: 'approved', publication: null, revision: 4 });
      const browse = (viewer = consumer) => registry.listPublishedReleases({ human: viewer, search: '', cursor: null, release: null });
      expect((await browse())?.total).toBe(0);
      expect(await registry.getManagementInstallations(approved.operatorId)).toEqual([]);
      expect((await registry.getManagementOperator(approved.operatorId)).ok).toBe(false);
      const group = { issuer: admin.human.issuer, id: 'engineering' };
      const audience = { mode: 'selected' as const, users: enterprise ? [] : [consumer.email], groups: enterprise ? [group] : [] };
      const publication = { releaseId: approved.id, revision: approved.operatorRevision, controlsRevision: 1, publicationRevision: 0,
        audience, bundleDigest: first.bundleDigest, manifestDigest: first.manifestDigest };
      if (!enterprise) expect((await registry.setCatalogPublication(approved.operatorId,
        { ...publication, audience: { ...audience, groups: [group] } }, admin)).ok).toBe(false);
      expect((await registry.setCatalogPublication(approved.operatorId, publication, admin)).ok).toBe(true);
      expect((await browse(other))?.total).toBe(0);
      const card = (await browse())!.items[0];
      expect(card).toMatchObject({ description: 'List the new release tags', installed: null, bundleDigest: candidate.bundleDigest });
      const search = (term: string) => registry.listPublishedReleases({ human: consumer, search: term, cursor: null, release: null });
      expect(await search('NEW release tags')).toEqual({ total: 1, items: [card], cursor: null });
      expect(await search('Different package metadata')).toEqual({ total: 0, items: [], cursor: null });
      expect((await registry.createPersonalInstallation({ ...card, human: other })).ok).toBe(false);
      const activated = await registry.createPersonalInstallation({ ...card, human: consumer });
      if (!activated.ok) throw new Error('Catalog copy unavailable');
      expect(activated.value).toMatchObject({ enabled: false, configurationJson: '{}', personalOwnerKey: await operatorOwnerKey(consumer) });
      expect((await registry.resolveManagementConfiguration(activated.value.id, await operatorOwnerKey(consumer))).ok).toBe(true);
      expect((await registry.resolveManagementConfiguration(id, await operatorOwnerKey(consumer))).ok).toBe(false);
      expect((await registry.resolveManagementConfiguration(activated.value.id, await operatorOwnerKey(human))).ok).toBe(false);
      expect((await registry.resolveManagementConfiguration(id, await operatorOwnerKey(human))).ok).toBe(true);
      await registry.setManagementControls({ ...controls, revision: 1, localCompilerCommit: null }, actor);
      expect(await browse()).toEqual({ total: 0, items: [], cursor: null });
      expect(await search('release tags')).toEqual({ total: 0, items: [], cursor: null });
      expect((await registry.setCatalogPublication(approved.operatorId, { ...publication, publicationRevision: 1, controlsRevision: 2 }, admin)).ok).toBe(false);
      await registry.setManagementControls({ ...controls, revision: 2 }, actor);
      expect(await search('release tags')).toMatchObject({ total: 1, items: [{ installed: { id: activated.value.id } }] });
      state.storage.sql.exec('UPDATE operator_bytes SET bytes=? WHERE digest=? AND part=0', new Uint8Array([0]), candidate.bundleDigest);
      expect((await registry.setCatalogPublication(approved.operatorId, { ...publication, publicationRevision: 1, controlsRevision: 3 }, admin)).ok).toBe(false);
    });
  });
  it('REQ-OPERATOR-043: private intake commits only a policy-approved disabled pin and never exposes a shared registration', async () => {
    const namespace = (env as unknown as { OPERATOR_REGISTRY: DurableObjectNamespace }).OPERATOR_REGISTRY;
    await runInDurableObject(namespace.get(namespace.newUniqueId()), async (_, state) => {
      const registry = new OperatorRegistry(state, { ENTERPRISE_MODE: 'active' } as Env);
      const human = { email: 'creator@example.test', subject: 'verified', issuer: 'https://access.example.test', audiences: ['app'],
        issuedAt: 1, expiresAt: Math.floor(Date.now() / 1000) + 3600 };
      const actor = { email: human.email, expiresAt: human.expiresAt * 1000 };
      const ownerKey = await operatorOwnerKey(human);
      const audience = { mode: 'selected' as const, users: [human.email], groups: [] };
      const nobody = { mode: 'nobody' as const, users: [], groups: [] };
      const limits = { inference: true, githubRead: true, githubWrite: false, httpHosts: [], portalTools: [], r2: false, automatic: false };
      const controls: ManagementControls = { revision: 0, managers: nobody, ceiling: { capabilities: ['fetch', 'inference'], resourceProfileIds: [] },
        permissions: { use: audience, createPrivate: audience, schedule: nobody, manageShared: nobody }, capabilityLimits: { private: limits, curated: limits } };
      const candidate = await readPrivatePackage(direct((await build()).files), compiler);
      const query = { ...human, groups: [], platformAdmin: true, ownerKey, useEligible: true, cursor: null };
      const install = (revision: number) => registry.installPrivatePackage({ human, revision, candidate, routes: [] });
      await registry.setManagementControls(controls, actor);
      expect((await install(1)).ok).toBe(false);
      await registry.setManagementControls({ ...controls, revision: 1, localCompilerCommit: compiler, capabilityLimits: {
        private: { ...limits, inference: false }, curated: limits } }, actor);
      expect((await install(2)).ok).toBe(false);
      expect(await registry.listManagementInstallationPage(query)).toEqual({ items: [], cursor: null });
      await registry.setManagementControls({ ...controls, revision: 2, localCompilerCommit: compiler }, actor);
      expect((await install(2)).ok).toBe(false);
      const saved = await install(3);
      if (!saved.ok) throw new Error('Expected private installation');
      expect(saved.value).toMatchObject({ enabled: false, revision: 1, personalOwnerKey: ownerKey, configurationJson: '{}' });
      expect((await install(3)).ok).toBe(false);
      expect((await registry.listManagementInstallationPage(query)).items).toHaveLength(1);
      expect((await registry.listManagementOperators({ ...query, limit: 50 })).items).toEqual([]);
      expect((await registry.getManagementOperator(saved.value.operatorId)).ok).toBe(false);
      expect(await registry.getManagementReleases(saved.value.operatorId)).toEqual([]);
      expect(await registry.setCatalogPublication(saved.value.operatorId, { revision: 1, controlsRevision: 3,
        releaseId: saved.value.releaseId!, publicationRevision: 0, bundleDigest: candidate.bundleDigest,
        manifestDigest: candidate.manifestDigest, audience }, { human, platformAdmin: true })).toEqual({ ok: false, reason: 'not-found' });
      expect((await registry.resolveManagementConfiguration(saved.value.id, 'b'.repeat(64))).ok).toBe(false);
      expect(await registry.resolveManagementConfiguration(saved.value.id, ownerKey)).toMatchObject({ ok: true,
        value: { operator: { source: { kind: 'local-build' } }, release: { bundleDigest: candidate.bundleDigest } } });
      expect((await registry.resolveManagementExecution(saved.value.id, ownerKey)).ok).toBe(false);
      const authority = { operatorRevision: 1, controlsRevision: 3, expiresAt: actor.expiresAt };
      expect(await registry.configurePersonalInstallation(saved.value.id, human, 1, '{"repository":"acme/project"}', authority))
        .toMatchObject({ ok: true, value: { enabled: false, revision: 2 } });
      expect(await registry.setManagementInstallationEnabled(saved.value.id, true, 2, authority, ownerKey))
        .toMatchObject({ ok: true, value: { enabled: true, revision: 3 } });
      expect((await registry.resolveManagementExecution(saved.value.id, ownerKey)).ok).toBe(true);
      await registry.setManagementControls({ ...controls, revision: 3, localCompilerCommit: null }, actor);
      expect((await registry.resolveManagementExecution(saved.value.id, ownerKey)).ok).toBe(false);
      expect((await registry.resolveManagementConfiguration(saved.value.id, ownerKey)).ok).toBe(false);
    });
  });
});
