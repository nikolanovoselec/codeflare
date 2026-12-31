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
