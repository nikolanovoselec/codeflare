import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const fixtureRequire = createRequire(import.meta.url);
export function fixtureEsbuild() {
  let modulePath;
  let imageFallback = false;
  try {
    modulePath = fixtureRequire.resolve('esbuild');
  } catch (error) {
    const installedPackage = fixtureRequire.resolve.paths('esbuild')
      ?.some((root) => existsSync(join(root, 'esbuild/package.json')));
    if (error.code !== 'MODULE_NOT_FOUND' || installedPackage) throw error;
    const imageRoot = '/opt/codeflare/npm-tools/node_modules/esbuild';
    const locked = JSON.parse(readFileSync(new URL('../../package-lock.json', import.meta.url), 'utf8'))
      .packages['node_modules/esbuild'].version;
    const installed = JSON.parse(readFileSync(join(imageRoot, 'package.json'), 'utf8'));
    if (installed.name !== 'esbuild' || installed.version !== locked) {
      throw new Error(`Approved image esbuild must match the locked version ${locked}`);
    }
    modulePath = join(imageRoot, 'lib/main.js');
    imageFallback = true;
  }
  // Loading failures are not a missing-package fallback: preserve them as failures.
  return { esbuild: fixtureRequire(modulePath), imageFallback };
}
