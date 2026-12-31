import { z } from 'zod';
import { compileOperatorPackage } from '../../scripts/operator-package/compiler.mjs';
import { ValidationError } from '../lib/error-types';
import { parseDispatcherApplication, parseOperatorManifest, validateDispatcherManifest } from './distribution';
import { FILES, MAX_ARCHIVE_BYTES, packageArchive, provenanceSchema } from './github-release-management';

// A supplied workflow is data, never proof that GitHub served the package.
const localProvenance = provenanceSchema.omit({ repositoryId: true, workflow: true }).extend({ origin: z.literal('local') });
export const LOCAL_PACKAGE_ENDPOINT = 'https://local-build.invalid/';
export interface PrivatePackage {
  origin: 'local-build'; manifestJson: string; requestedCapabilities: string[]; manifestDigest: string; bundleDigest: string;
  bundleBytes: Uint8Array; sourceCommit: string; compilerCommit: string;
}

async function assets(request: Request) {
  const type = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (type !== 'application/zip' && type !== 'multipart/form-data') throw new Error('Unsupported media type');
  if (!request.body || Number(request.headers.get('content-length')) > MAX_ARCHIVE_BYTES) throw new Error('Invalid length');
  const reader = request.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if ((length += value.byteLength) > MAX_ARCHIVE_BYTES) { await reader.cancel(); throw new Error('Oversized package'); }
    chunks.push(value.slice());
  }
  const body = new Blob(chunks, { type: request.headers.get('content-type')! });
  if (type === 'application/zip') return packageArchive(new Uint8Array(await body.arrayBuffer()), true);
  const files = new Map<string, Uint8Array>();
  const form = await new Response(body, { headers: { 'content-type': request.headers.get('content-type')! } }).formData();
  for (const [name, file] of form.entries()) {
    if (typeof file === 'string' || name !== file.name || !(FILES as readonly string[]).includes(name) || files.has(name)
      || file.size > (name === 'operator-bundle.json' ? 8 * 1024 * 1024 : 64 * 1024)) throw new Error('Invalid asset');
    files.set(name, new Uint8Array(await file.arrayBuffer()));
  }
  if (files.size !== FILES.length) throw new Error('Incomplete package');
  return files;
}

/** Reproduce all three files with the host compiler. Never import or execute a supplied module. */
export async function readPrivatePackage(request: Request, approvedCompiler: string): Promise<PrivatePackage> {
  try {
    const files = await assets(request);
    const text = new TextDecoder('utf-8', { fatal: true });
    const manifest = parseOperatorManifest(text.decode(files.get(FILES[0])), LOCAL_PACKAGE_ENDPOINT);
    validateDispatcherManifest(manifest);
    const provenance = z.union([localProvenance, provenanceSchema]).parse(JSON.parse(text.decode(files.get(FILES[2]))));
    const { sourceCommit, compilerCommit, manifestDigest, bundleDigest } = provenance;
    if (!compilerCommit || compilerCommit !== approvedCompiler || manifest.artifact.sha256 !== bundleDigest) throw new Error('Invalid identity');
    const bundleBytes = files.get(FILES[1])!;
    const bundle = await parseDispatcherApplication(bundleBytes, bundleDigest, sourceCommit);
    const rebuilt = await compileOperatorPackage({ manifest, bundle, provenance });
    for (const name of FILES) {
      const original = files.get(name)!;
      const generated = rebuilt.files.get(name);
      if (!generated || original.length !== generated.length || original.some((byte, i) => byte !== generated[i])) throw new Error('Asset mismatch');
    }
    return { origin: 'local-build', manifestJson: JSON.stringify(manifest), requestedCapabilities: manifest.requiredCapabilities,
      manifestDigest, bundleBytes, bundleDigest, sourceCommit, compilerCommit };
  } catch {
    throw new ValidationError('Invalid private Operator package');
  }
}
