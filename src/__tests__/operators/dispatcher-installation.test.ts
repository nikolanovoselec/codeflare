/// <reference types="@cloudflare/vitest-plugin/types" />
import { afterEach, describe, expect, it, vi } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import { OperatorRegistry } from '../../operators/registry';
import { releaseBriefPackage } from './fixtures/release-brief';
import { normalDispatcherBundle } from './fixtures/normal-dispatcher';
import { createHash } from 'node:crypto';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const authority = { operatorRevision: 1, controlsRevision: 1, expiresAt: 2_000_000_000_000 };
const policy = { capabilities: ['fetch', 'inference'], resourceProfileId: null };
const grant = { users: ['invoker@example.test'], groups: [] };
const config = { repository: 'acme/widget', every: 900, automatic: true };
const admission = { installationId: 'install', activityId: 'activity', intentDigest: 'f'.repeat(64),
  expectedInstallationRevision: 3, expectedOperatorRevision: 1, expectedControlsRevision: 1, deadline: authority.expiresAt };

afterEach(() => { vi.restoreAllMocks(); });

describe('REQ-OPERATOR-046/107/225: one approved application, no deployment', () => {
  it.each(['valid', 'pre-cutover', 'legacy', 'mixed', 'changed bytes', 'changed source', 'missing compiler', 'invalid configuration',
    'missing capability', 'stale approval', 'stale revision', 'revoked during verification'])(
    'binds enablement and admission to the exact approved application: %s', async fault => {
      const namespace = (env as unknown as { OPERATOR_REGISTRY: DurableObjectNamespace }).OPERATOR_REGISTRY;
      await runInDurableObject(namespace.get(namespace.newUniqueId()), async (_, ctx) => {
        const registry = new OperatorRegistry(ctx, {});
        await registry.getManagementControls();
        const { bundle, manifest, provenance } = releaseBriefPackage();
        const wire = JSON.stringify(fault === 'legacy' ? normalDispatcherBundle() : fault === 'mixed'
          ? { ...bundle, className: 'FlueDispatcherAgent' } : bundle);
        const bundleDigest = hash(wire);
        const operator = { id: 'operator', revision: 1, repositoryId: 417, sourceRevision: 1,
          profile: 'dispatcher', realm: 'internal', policy, managers: grant, invokers: grant,
          repositoryUrl: 'https://github.com/acme/release-brief', approvedWorkflow: { id: 9, ref: 'refs/heads/main' } };
        const installation = { id: 'install', operatorId: 'operator', name: 'Example', enabled: fault === 'pre-cutover',
          revision: 2, releaseId: 'release', approvedSourceRevision: fault === 'stale approval' ? 0 : 1,
          configurationJson: JSON.stringify(fault === 'invalid configuration' ? { ...config, every: '900' } : config),
          policy: fault === 'missing capability' ? { ...policy, capabilities: ['fetch'] } : policy };
        const release = { id: 'release', operatorId: 'operator', repositoryId: 417, sourceRevision: 1,
          ...(fault !== 'pre-cutover' && { applicationVersion: 3 }), approved: true, bundleDigest,
          sourceCommit: fault === 'changed source' ? 'b'.repeat(40) : bundle.sourceCommit,
          requestedCapabilities: manifest.requiredCapabilities, provenance: fault === 'missing compiler' ? {} : provenance };
        const sql = ctx.storage.sql;
        sql.exec('INSERT INTO operator_catalog VALUES(?,?,?,?,?,?)', 'operator', 'dispatcher', 'internal', 1, '', JSON.stringify(operator));
        sql.exec('INSERT INTO operator_management_controls VALUES(1,?)', JSON.stringify({ revision: 1, managers: grant,
          ceiling: { capabilities: policy.capabilities, resourceProfileIds: [] } }));
        sql.exec('INSERT INTO operator_installations VALUES(?,?,?,?,?)', 'install', 'operator', 'example', Number(installation.enabled), JSON.stringify(installation));
        sql.exec('INSERT INTO operator_releases VALUES(?,?,?,?)', 'release', 'operator', JSON.stringify(release),
          JSON.stringify({ ...manifest, artifact: { path: '/operator-bundle.json', url: 'https://github.com/operator-bundle.json', sha256: bundleDigest } }));
        sql.exec('INSERT INTO operator_bytes VALUES(?,?,?)', bundleDigest, 0, new TextEncoder().encode(fault === 'changed bytes' ? wire + ' ' : wire));
        const sent: string[] = [];
        vi.spyOn(globalThis, 'fetch').mockImplementation(async url => { sent.push(String(url)); throw Error('Unexpected request'); });
        if (fault === 'revoked during verification') {
          const read = registry.getManagementBundle.bind(registry);
          vi.spyOn(registry, 'getManagementBundle').mockImplementationOnce(async digest => {
            const bytes = await read(digest);
            sql.exec('UPDATE operator_catalog SET data=? WHERE id=?', JSON.stringify({ ...operator, revision: 2 }), 'operator');
            return bytes;
          });
        }
        if (fault === 'pre-cutover') {
          expect(await registry.resolveManagementExecution('install')).toMatchObject({ ok: false });
          expect(await registry.admitManagement({ ...admission, expectedInstallationRevision: 2 })).toMatchObject({ ok: false });
        }
        const enabled = await registry.setManagementInstallationEnabled('install', true, fault === 'stale revision' ? 1 : 2, authority)
          .catch(error => { if (error.statusCode !== 400) throw error; return { ok: false }; });
        expect(enabled.ok).toBe(fault === 'valid');
        expect((await registry.admitManagement(admission)).ok).toBe(fault === 'valid');
        expect((await registry.getManagementAdmission('activity')) !== null).toBe(fault === 'valid');
        expect(await ctx.storage.getAlarm()).toBeNull();
        expect(sent).toEqual([]);
      });
    });
});
