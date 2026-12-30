import { expect, it, vi } from 'vitest';
import { AGENTS_SEEDED_CONFIGS } from '../../lib/agent-seed.generated';
import { refreshGithubReleases } from '../../operators/github-release-management';
import { sealOperatorSecret } from '../../operators/protected-secrets';
import { materializeStarter } from './fixtures/operator-authoring.mjs';
import { releaseBriefGitHub } from './fixtures/release-brief';

it.each([false, true])('REQ-AGENT-366: verifies immutable acquisition of the projected application (milestone=%s)', async milestone => {
  const built = await materializeStarter(AGENTS_SEEDED_CONFIGS, 'default', milestone);
  const github = await releaseBriefGitHub(built.files);
  const encryption = { ENCRYPTION_KEY: btoa('k'.repeat(32)) };
  const githubPatCiphertext = await sealOperatorSecret('fixture-read', encryption, { recordId: 'brief', purpose: 'connection' });
  const human = { subject: 'user', email: 'user@example.test', issuer: 'https://access.example.test', audiences: ['test'],
    issuedAt: 1, expiresAt: Math.floor(Date.now() / 1000) + 60 };
  const grant = { users: [human.email], groups: [] };
  const stored: Uint8Array[] = [];
  vi.stubGlobal('fetch', github.fetcher);
  try {
    const releases = await refreshGithubReleases({ encryption, human, reauthorize: async () => human, controlsRevision: 1,
      registry: {
        registerManagement: async () => { throw Error('Unexpected registration'); },
        setManagementSource: async () => { throw Error('Unexpected source change'); },
        getManagementReleases: async () => [],
        getManagementAcquisition: async () => ({ ok: true, value: { id: 'brief', repositoryUrl: github.repositoryUrl,
          repositoryId: 417, sourceRevision: 1, revision: 1, profile: 'dispatcher', realm: 'internal', managers: grant, invokers: grant,
          githubPatCiphertext, approvedWorkflow: { id: 9, ref: '.github/workflows/release.yml@refs/heads/main' },
          policy: { capabilities: ['fetch', 'inference'], resourceProfileId: null } } }),
        replaceManagementReleases: async (_, __, candidates) => {
          stored.push(...candidates.map(item => item.bundleBytes));
          return { ok: true, value: candidates.map(item => item.release) };
        },
      } }, 'brief', 1);
    expect(stored).toEqual([built.files.get('operator-bundle.json')]);
    expect(releases).toMatchObject([{ approved: false, applicationVersion: 3, bundleDigest: built.bundleDigest,
      manifestDigest: built.manifestDigest, provenance: { compilerCommit: built.provenance.compilerCommit, artifactDigest: github.artifactDigest } }]);
  } finally { vi.unstubAllGlobals(); }
});
