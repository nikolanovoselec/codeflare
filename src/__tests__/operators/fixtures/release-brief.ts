import { createHash } from 'node:crypto';
import { strToU8, zipSync } from 'fflate';
import { createOperatorGitHubFixture } from '../../helpers/operator-github-fixture';
import { normalDispatcherBundle } from './normal-dispatcher';

// Self-contained entry shared by the package and the in-process Loader transport. No SDK or secrets.
export async function releaseBriefEntry(request: Request) {
  const { initialData } = await request.json() as { initialData: { input: { repository?: string }; configuration: { repository: string } } };
  const repository = initialData.input.repository ?? initialData.configuration.repository;
  return Response.json({ kind: 'dispatch', checkpoint: { repository }, context: { repository },
    instructions: 'Summarize a stable release and cite a quote.', tools: [{ name: 'read_release', description: 'Read published release' }],
    message: `Read the latest stable release for ${repository} and cite an exact quote.` });
}

// A read-only release brief can take its repository from saved settings on an empty timer invocation.
export function releaseBriefPackage() {
  const repository = { type: 'string', pattern: '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$', maxLength: 201 };
  const sourceCommit = 'a'.repeat(40);
  return {
    manifest: { schemaVersion: 1, interfaceVersion: 1, id: 'release-brief', name: 'Release brief',
      description: 'Summarize the latest stable release.', profile: 'dispatcher', coreVersion: '1', intentVersion: '1',
      inputSchema: { type: 'object', additionalProperties: false, properties: { repository } },
      outputSchema: { type: 'object', additionalProperties: false, required: ['repository', 'tag', 'summary', 'quote', 'source'],
        properties: { repository, tag: { type: 'string' }, summary: { type: 'string' }, quote: { type: 'string' }, source: { type: 'string' } } },
      requiredCapabilities: ['fetch', 'inference'],
      application: { controlVersion: 1, configurationSchema: { type: 'object', required: ['repository'], properties: {
        repository, automatic: { type: 'boolean', default: false }, every: { type: 'integer', minimum: 1, default: 900 },
      } }, schedule: { enabledPath: '/automatic', intervalSecondsPath: '/every' } } },
    bundle: { schemaVersion: 3, sourceCommit, compatibilityDate: '2026-09-10', compatibilityFlags: ['nodejs_compat'],
      mainModule: 'brief.js', modules: { 'brief.js': { js: `export default { fetch: ${releaseBriefEntry.toString()} };` } } },
    provenance: { repositoryId: 417, sourceCommit, compilerCommit: 'c'.repeat(40),
      workflow: { id: 9, ref: 'refs/heads/main', runId: 701, runAttempt: 1 } },
  };
}

const { manifest, bundle, provenance } = releaseBriefPackage();
const generated = normalDispatcherBundle();
const { hosting, ...generatedClass } = generated;
export const invalidBriefPackages = [
  { fault: 'substituted source', bundle: { ...bundle, sourceCommit: 'b'.repeat(40) } },
  { fault: 'absent source', bundle: { ...bundle, sourceCommit: undefined } },
  { fault: 'standard Worker substitution', bundle: { schemaVersion: 1, interfaceVersion: 1, compatibilityDate: '2026-02-05',
    compatibilityFlags: bundle.compatibilityFlags, mainModule: bundle.mainModule, modules: bundle.modules } },
  { fault: 'unknown format', bundle: { ...bundle, schemaVersion: 4 } },
  { fault: 'generated class', bundle: { ...generatedClass, schemaVersion: 1 } },
  { fault: 'generated deployment', bundle: generated },
  { fault: 'mixed hosting', bundle: { ...bundle, hosting } },
  { fault: 'mixed SDK versions', bundle: { ...bundle, versions: generated.versions } },
  { fault: 'mixed class', bundle: { ...bundle, className: generated.className } },
  { fault: 'inherited outbound', bundle: { ...bundle, globalOutbound: true } },
  { fault: 'absent main module', bundle: { ...bundle, mainModule: 'missing.js' } },
  { fault: 'missing compiler pin', provenance: { ...provenance, compilerCommit: undefined } },
  { fault: 'non-string source', bundle: { ...bundle, sourceCommit: [bundle.sourceCommit] } },
  { fault: 'missing result schema', manifest: { ...manifest, outputSchema: undefined } },
  { fault: 'workspace capability', manifest: { ...manifest, requiredCapabilities: ['session'] } },
  { fault: 'unknown input type', manifest: { ...manifest, inputSchema: { type: 'shell' } } },
  { fault: 'unknown result type', manifest: { ...manifest, outputSchema: { type: 'shell' } } },
  { fault: 'overlapping schedule fields', manifest: { ...manifest, application: { ...manifest.application,
    schedule: { enabledPath: '/automatic', intervalSecondsPath: '/automatic' } } } },
  { fault: 'absent application', manifest: { ...manifest, application: undefined } },
  { fault: 'incompatible manifest schema', manifest: { ...manifest, schemaVersion: 3 } },
  { fault: 'incompatible control version', manifest: { ...manifest, application: { ...manifest.application, controlVersion: 2 } } },
  { fault: 'malformed input schema', manifest: { ...manifest, inputSchema: [] } },
  { fault: 'malformed result schema', manifest: { ...manifest, outputSchema: [] } },
  { fault: 'malformed configuration schema', manifest: { ...manifest, application: { ...manifest.application, configurationSchema: [] } } },
  { fault: 'Conductor substitution', manifest: { ...manifest, profile: 'conductor' } },
].map(({ fault, ...patch }) => ({ fault, input: { manifest, bundle, provenance, ...patch } }));

const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

// Independent publisher for the installation control and adversarial packages. Keep all hashes
// consistent so acquisition must reject the package itself, not unrelated archive corruption.
export function publisherFiles(input: { manifest: object; bundle: object; provenance: object }) {
  const bundleBytes = strToU8(JSON.stringify(input.bundle));
  const bundleDigest = digest(bundleBytes);
  const manifestBytes = strToU8(JSON.stringify({ ...input.manifest, artifact: { path: '/operator-bundle.json', sha256: bundleDigest } }));
  return new Map([
    ['operator-bundle.json', bundleBytes], ['operator-manifest.json', manifestBytes],
    ['operator-provenance.json', strToU8(JSON.stringify({ ...input.provenance, manifestDigest: digest(manifestBytes), bundleDigest }))],
  ]);
}

/** Keep the standard GitHub repository, tag, workflow and run. Supply the same bytes via both transports. */
export async function releaseBriefGitHub(files: ReadonlyMap<string, Uint8Array>, revision?: { sourceCommit: string; runId: number; offset: number }) {
  const github = await createOperatorGitHubFixture({ repositoryName: 'release-brief', profile: 'dispatcher', revision });
  const archive = zipSync(Object.fromEntries(files), { level: 0 });
  const assets = github.assets.map(asset => {
    const bytes = files.get(asset.name)!;
    return { ...asset, size: bytes.byteLength, digest: `sha256:${digest(bytes)}` };
  });
  const fetcher = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const response = await github.fetcher(request);
    if (!response.ok) return response;
    const path = new URL(request.url).pathname;
    if (path.endsWith('/releases')) {
      const [release] = await response.json() as object[];
      return Response.json([{ ...release, assets }]);
    }
    const asset = assets.find(item => path.endsWith(`/releases/assets/${item.id}`));
    if (asset) return new Response(files.get(asset.name)!);
    if (path.endsWith('/artifacts')) {
      const { artifacts } = await response.json() as { artifacts: object[] };
      return Response.json({ total_count: 1, artifacts: [{ ...artifacts[0], size_in_bytes: archive.length, digest: `sha256:${digest(archive)}` }] });
    }
    if (path.endsWith('/zip')) return new Response(archive);
    return response;
  };
  return { fetcher, requests: github.requests, repositoryUrl: 'https://github.com/acme/release-brief', artifactDigest: digest(archive) };
}
