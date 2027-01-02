import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { compileOperatorPackage } from '../../../scripts/operator-package/compiler.mjs';
import { parseDispatcherApplication, parseOperatorBundle, parseOperatorManifest } from '../../operators/distribution';
import { invalidBriefPackages, releaseBriefPackage } from './fixtures/release-brief';

const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const manifest = (profile: 'conductor' | 'dispatcher' = 'conductor') => ({ schemaVersion: 1, interfaceVersion: 1,
  id: 'fixture', name: 'Fixture', description: '', coreVersion: '1', intentVersion: '1', profile,
  inputSchema: { type: 'object' }, outputSchema: { type: 'object' }, requiredCapabilities: [] });
const standard = () => ({ schemaVersion: 1, interfaceVersion: 1, compatibilityDate: '2026-02-05',
  compatibilityFlags: ['nodejs_compat'], mainModule: 'worker.js', modules: {
    'worker.js': { js: 'export default {}' }, 'resources/rules.txt': { text: 'exact bytes\n' },
  }, resources: { schemaVersion: 1, files: [{ source: 'resources/rules.txt', destination: 'review/rules.txt' }] } });
function bytes(result: Awaited<ReturnType<typeof compileOperatorPackage>>, name: string) {
  return result.files.get(name)!;
}

describe('application-only Dispatcher compiler', () => {
  it('REQ-OPERATOR-220/044: reproduces all three release-brief assets and pins only the application modules', async () => {
    const input = releaseBriefPackage();
    const first = await compileOperatorPackage(input);
    const second = await compileOperatorPackage(releaseBriefPackage());
    expect([...first.files.keys()].sort()).toEqual(['operator-bundle.json', 'operator-manifest.json', 'operator-provenance.json']);
    expect(second.files).toEqual(first.files);
    const bundle = bytes(first, 'operator-bundle.json');
    const manifestBytes = bytes(first, 'operator-manifest.json');
    const published = parseOperatorManifest(new TextDecoder().decode(manifestBytes), 'https://github.com/');
    expect(published).toMatchObject({ ...input.manifest, artifact: { path: '/operator-bundle.json', sha256: sha(bundle) } });
    expect(JSON.parse(new TextDecoder().decode(bundle))).toEqual(input.bundle);
    expect(JSON.parse(new TextDecoder().decode(bytes(first, 'operator-provenance.json')))).toEqual({
      ...input.provenance, manifestDigest: sha(manifestBytes), bundleDigest: sha(bundle),
    });
    await expect(parseDispatcherApplication(bundle, published.artifact.sha256, input.provenance.sourceCommit)).resolves.toEqual(input.bundle);
    await expect(parseOperatorBundle(bundle, published.artifact.sha256)).rejects.toThrow(/Invalid or incompatible operator artifact/);
  });

  it('REQ-OPERATOR-247: review requires a scheduled Dispatcher at compilation and acquisition', async () => {
    const input = releaseBriefPackage();
    input.manifest.requiredCapabilities = ['catalog-review'];
    await expect(compileOperatorPackage(input)).rejects.toThrow();
    input.manifest.requiredCapabilities.push('inference');
    const built = await compileOperatorPackage(input);
    expect(parseOperatorManifest(JSON.stringify(built.manifest), 'https://github.com/').requiredCapabilities).toEqual(['catalog-review', 'inference']);
    const application = { controlVersion: 1 };
    await expect(compileOperatorPackage({ ...input, manifest: { ...input.manifest, application } })).rejects.toThrow();
    expect(() => parseOperatorManifest(JSON.stringify({ ...built.manifest, application }), 'https://github.com/')).toThrow();
  });

  it('refuses a package-supplied host module even with a matching digest', async () => {
    const { bundle, provenance } = releaseBriefPackage();
    const forged = new TextEncoder().encode(JSON.stringify({ ...bundle, modules: { ...bundle.modules,
      'codeflare-dispatcher-v1.js': { js: 'export const application = () => null' } } }));
    await expect(parseDispatcherApplication(forged, sha(forged), provenance.sourceCommit)).rejects.toThrow();
  });

  it.each(invalidBriefPackages)('REQ-OPERATOR-030/220: refuses release-brief compilation with $fault', async ({ input }) => {
    await expect(compileOperatorPackage(input)).rejects.toThrow(/Invalid operator package/);
  });
});

describe('shared operator package compiler', () => {
  it('REQ-OPERATOR-044: preserves application-owned configuration and generic scheduling metadata without a first-party identity', async () => {
    const application = { controlVersion: 1, githubWriteRepositoriesPath: '/project', configurationSchema: { type: 'object', properties: {
      project: { type: 'string', title: 'Project to summarize' },
      timer: { type: 'object', properties: { enabled: { type: 'boolean', default: false }, every: { type: 'integer', minimum: 1 } } },
    } }, schedule: { enabledPath: '/timer/enabled', intervalSecondsPath: '/timer/every' } };
    const result = await compileOperatorPackage({ ...releaseBriefPackage(), manifest: { ...manifest('dispatcher'), id: 'release-notes', application } });
    const published = parseOperatorManifest(new TextDecoder().decode(bytes(result, 'operator-manifest.json')), 'https://operators.example.test/');
    expect(published.application).toEqual(application);
    expect(published.id).toBe('release-notes');
    await expect(parseDispatcherApplication(bytes(result, 'operator-bundle.json'), published.artifact.sha256, releaseBriefPackage().provenance.sourceCommit))
      .resolves.toEqual(releaseBriefPackage().bundle);
  });

  it('REQ-OPERATOR-210: preserves optional package-owned recovery metadata through compilation and acquisition', async () => {
    const recovery = { label: 'Reset Locks', description: 'Release failed work without removing its history.', prefix: 'example:claim:' };
    const application = { controlVersion: 1, recovery };
    const result = await compileOperatorPackage({ ...releaseBriefPackage(), manifest: { ...manifest('dispatcher'), id: 'independent-application', application } });
    const published = parseOperatorManifest(new TextDecoder().decode(bytes(result, 'operator-manifest.json')), 'https://operators.example.test/');
    expect(published.application?.recovery).toEqual(recovery);
    await expect(parseDispatcherApplication(bytes(result, 'operator-bundle.json'), published.artifact.sha256, releaseBriefPackage().provenance.sourceCommit))
      .resolves.toEqual(releaseBriefPackage().bundle);
  });

  it.each([
    { controlVersion: 2 },
    { controlVersion: 1, configurationSchema: [] },
    { controlVersion: 1, schedule: { enabledPath: 'timer/enabled', intervalSecondsPath: '/timer/every' } },
    { controlVersion: 1, schedule: { enabledPath: '/__proto__/enabled', intervalSecondsPath: '/timer/every' } },
    { controlVersion: 1, schedule: { enabledPath: '/timer/enabled', intervalSecondsPath: '/constructor/prototype' } },
    { controlVersion: 1, schedule: { enabledPath: '/timer/~2enabled', intervalSecondsPath: '/timer/every' } },
    { controlVersion: 1, schedule: { enabledPath: '/timer/enabled', intervalSecondsPath: '/timer/every', authority: 'caller' } },
    ...[
      { label: '', description: 'Explain recovery', prefix: 'claim:' },
      { label: 'x'.repeat(81), description: 'Explain recovery', prefix: 'claim:' },
      { label: 'Reset', description: '', prefix: 'claim:' },
      { label: 'Reset', description: 'x'.repeat(513), prefix: 'claim:' },
      { label: 'Reset\nNow', description: 'Explain recovery', prefix: 'claim:' },
      { label: 'Reset', description: 'Explain recovery', prefix: '../private:' },
      { label: 'Reset', description: 'Explain recovery', prefix: '' },
      { label: 'Reset', description: 'Explain recovery', prefix: 'claim:', ownerKey: 'caller' },
    ].map(recovery => ({ controlVersion: 1, recovery })),
    { controlVersion: 1, ownerKey: 'caller' },
    { controlVersion: 1, githubWriteRepositoriesPath: '/__proto__/repositories' },
  ])('REQ-OPERATOR-030: rejects invalid application descriptors at compilation and acquisition: %j', async application => {
    const base = await compileOperatorPackage(releaseBriefPackage());
    await expect(compileOperatorPackage({ ...releaseBriefPackage(), manifest: { ...manifest('dispatcher'), application } }))
      .rejects.toThrow(/Invalid operator package/);
    expect(() => parseOperatorManifest(JSON.stringify({ ...base.manifest, application }), 'https://operators.example.test/'))
      .toThrow(/Invalid or incompatible operator manifest/);
  });

  it('requires source, compiler and workflow provenance for an application', async () => {
    const { manifest, bundle } = releaseBriefPackage();
    await expect(compileOperatorPackage({ manifest, bundle })).rejects.toThrow(/Invalid operator package/);
  });

  it('deterministically emits the existing standard bundle and exact resource metadata', async () => {
    const input = { manifest: manifest(), bundle: standard() };
    const first = await compileOperatorPackage(input); const second = await compileOperatorPackage(input);
    expect([...first.files].map(([name, value]) => [name, Buffer.from(value).toString('hex')]))
      .toEqual([...second.files].map(([name, value]) => [name, Buffer.from(value).toString('hex')]));
    const parsedManifest = parseOperatorManifest(new TextDecoder().decode(bytes(first, 'operator-manifest.json')), 'https://operators.example.test/discovery');
    const parsed = await parseOperatorBundle(bytes(first, 'operator-bundle.json'), parsedManifest.artifact.sha256);
    expect(parsed.resources?.files[0]).toMatchObject({ size: 12, sha256: sha(new TextEncoder().encode('exact bytes\n')) });
  });

  it.each([
    () => ({ manifest: manifest(), bundle: { ...standard(), mainModule: '../worker.js' } }),
    () => ({ manifest: manifest(), bundle: { ...standard(), resources: { schemaVersion: 1, files: [{ source: 'missing', destination: 'review/file' }] } } }),
    () => ({ manifest: manifest(), bundle: { ...standard(), bindings: { SECRET: 'value' } } }),
    () => ({ manifest: { ...manifest(), credentials: 'secret' }, bundle: standard() }),
    () => ({ manifest: manifest(), bundle: { ...standard(), outbound: 'https://example.test' } }),
    () => ({ ...releaseBriefPackage(), bundle: { ...releaseBriefPackage().bundle, globalOutbound: true } }),
  ])('REQ-OPERATOR-044: denies unsafe paths, invalid resources, and package-supplied authority', async makeInput => {
    await expect(compileOperatorPackage(makeInput())).rejects.toThrow(/Invalid operator package/);
  });
});
