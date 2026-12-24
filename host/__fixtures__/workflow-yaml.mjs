import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

// CI installs the root dependency. Only a missing checkout copy permits the
// image parser; a broken installation must still fail the workflow tests.
const local = fileURLToPath(new URL('../../node_modules/yaml', import.meta.url));
const root = lstatSync(local, { throwIfNoEntry: false }) ? local : '/opt/codeflare/oxlint/node_modules/yaml';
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
