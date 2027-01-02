// The managed runner launches only this image-owned entry. Read project files as data;
// never load a compiler, module, test, build script or dependency from the workspace.
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdtemp, open, readFile, realpath, writeFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { compileOperatorPackage } from './compiler.mjs';
import { managedCompilerCommit as compilerCommit } from './managed-compiler.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');
async function input(root, name, limit = 65536) {
  const path = join(root, name);
  if (await realpath(path) !== path) throw Error('Expected regular project inputs');
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (!info.isFile() || !info.size || info.size > limit) throw Error('Invalid project input');
    const bytes = Buffer.alloc(info.size + 1);
    if ((await handle.read(bytes)).bytesRead !== info.size) throw Error('Project input changed');
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, info.size));
  } finally { await handle.close(); }
}

export async function buildPrivateOperator(directory, tested) {
  const root = await realpath(directory);
  const pin = JSON.parse(await input(root, 'package.json')).operatorCompiler;
  if (pin?.repository !== 'nikolanovoselec/codeflare' || pin.commit !== compilerCommit) throw Error('Compiler pin mismatch');
  for (const name of ['compiler.mjs', 'cli.mjs', 'dispatcher.ts', 'dispatcher-runtime.mjs']) {
    const bytes = await readFile(new URL(name, import.meta.url));
    if (pin.files?.[`scripts/operator-package/${name}`] !== sha(bytes)
      || name === 'dispatcher.ts' && await input(root, name) !== bytes.toString('utf8')) throw Error('Compiler inputs changed');
  }
  const source = await input(root, 'src/app.ts', 8 * 1024 * 1024);
  const descriptor = await input(root, 'operator-package.json');
  if (sha(JSON.stringify([source, descriptor])) !== tested) throw Error('Source changed since testing');
  // The v3 source identity is 40 hex characters. This is a local content ID, not a Git claim.
  const sourceCommit = tested.slice(0, 40);
  const js = stripTypeScriptTypes(source);
  const compiled = await compileOperatorPackage({ manifest: JSON.parse(descriptor).manifest,
    provenance: { origin: 'local', compilerCommit, sourceCommit },
    bundle: { schemaVersion: 3, sourceCommit, compatibilityDate: '2026-09-10', compatibilityFlags: ['nodejs_compat'],
      mainModule: 'app.js', modules: { 'app.js': { js } } } });
  const output = await mkdtemp(join(root, 'operator-build-'));
  for (const [name, data] of compiled.files) await writeFile(join(output, name), data, { flag: 'wx', mode: 0o600 });
  return { directory: basename(output), compilerCommit, sourceCommit, build: `${compiled.manifestDigest}.${compiled.bundleDigest}` };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = await buildPrivateOperator(process.cwd(), process.argv[2]);
    console.log(JSON.stringify(result));
  } catch {
    console.error('Operator build failed. Check the compiler pin, source, descriptor and tested digest. Do not install.');
    process.exitCode = 1;
  }
}
