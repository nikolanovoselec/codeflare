import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

// CI installs the root dependency. Never retry a broken project installation.
const project = fileURLToPath(new URL('../../', import.meta.url));
const local = join(project, 'node_modules/yaml');
let root = local;
if (!lstatSync(local, { throwIfNoEntry: false })) {
  const provider = '/opt/codeflare/safe-checks/provision.mjs';
  if (lstatSync(provider, { throwIfNoEntry: false })) {
    const prefix = await (await import(provider)).findPrepared(project, 'node-test');
    if (!prefix) throw Error('Prepare the project node-test dependencies with prepare_local_checks');
    root = join(prefix, 'node_modules/yaml');
  } else {
    root = '/opt/codeflare/oxlint/node_modules/yaml'; // Pre-migration session image.
  }
}
const require = createRequire(import.meta.url);
const entry = realpathSync(require.resolve(root));
if (!entry.startsWith(root + sep)) throw new Error('YAML parser resolved outside its package');
if (root !== local) {
  const locked = JSON.parse(readFileSync(new URL('../../package-lock.json', import.meta.url), 'utf8')).packages['node_modules/yaml'];
  const installed = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  if (installed.name !== 'yaml' || installed.version !== locked.version) {
    throw new Error(`Image YAML parser must match the locked version ${locked.version}`);
  }
}
export const { parse } = require(entry);
