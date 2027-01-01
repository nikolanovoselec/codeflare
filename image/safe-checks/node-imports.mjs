// Loaded only for a prepared check. The wrapper supplies both canonical paths
// on this module's URL, not through project settings, NODE_PATH or a CLI option.
import { existsSync, realpathSync } from 'node:fs';
import { createRequire, isBuiltin, registerHooks } from 'node:module';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const params = new URL(import.meta.url).searchParams;
const root = params.get('root');
const prefix = params.get('prefix');
const modules = join(prefix, 'node_modules');
const runner = params.get('runner');

function packageName(id) {
  if (isBuiltin(id)) return;
  return /^((?:@[\w.-]+\/)?[\w-][\w.-]*)(?:\/|$)/u.exec(id)?.[1];
}

function inside(directory, file) {
  return file.startsWith(`${directory}/`);
}

function checkPath(file) {
  const path = realpathSync(file);
  if (!inside(root, path) && !inside(modules, path)) throw Error('Dependency resolved outside the repository and prepared packages');
}

function projectBase(name, parent = '') {
  for (let dir = process.cwd(); dir === root || inside(root, dir); dir = dirname(dir)) {
    if (existsSync(join(dir, parent, 'node_modules', name))) return join(dir, parent, 'package.json');
  }
}

// Probe the package itself, not just an individual export. A local package with
// a broken entry or missing subpath must report its own error, never be retried.
function resolutionBase(name, importer) {
  // Prepared plugins must share the selected Vitest, even when it is local.
  if (runner && name === 'vitest') return runner;
  // Preserve the importer's own nested versions first. A prepared plugin can
  // share an installed project dependency just as project code can use a
  // missing dependency from the prepared tree. Never search outside either.
  const prepared = inside(modules, importer);
  const boundary = prepared ? prefix : root;
  const tree = importer.indexOf('/node_modules/', boundary.length);
  for (let dir = dirname(importer); dir === boundary || inside(boundary, dir); dir = dirname(dir)) {
    // A project copy can appear after preparation. At each package boundary
    // prefer it to the cached peer, never to a nearer locked dependency.
    if (prepared && inside(join(dir, 'node_modules'), importer)) {
      const local = projectBase(name, dir.slice(tree));
      if (local) return local;
    }
    const candidate = join(dir, 'node_modules', name);
    // The prepared mirror can contain just a package's missing children,
    // without the package itself. Only a package with a manifest is present.
    if (existsSync(prepared ? join(candidate, 'package.json') : candidate)) return;
    if (!prepared && tree !== -1 && dir.length > tree) {
      const mirror = join(prefix, dir.slice(tree), 'node_modules');
      if (existsSync(join(mirror, name, 'package.json'))) return mirror;
    }
  }
  if (prepared) return;
  return existsSync(join(modules, name, 'package.json')) ? modules : undefined;
}

registerHooks({ resolve(id, context, next) {
  const name = packageName(id);
  if (!name || !context.parentURL?.startsWith('file:')) return next(id, context);
  const importer = fileURLToPath(context.parentURL);
  if (!inside(root, importer) && !inside(prefix, importer)) return next(id, context);
  const base = resolutionBase(name, importer);
  let result;
  if (!base || base === importer) result = next(id, context);
  else if ([...context.conditions].includes('require')) result = next(createRequire(base).resolve(id), context);
  else result = next(id, { ...context, parentURL: pathToFileURL(base).href });
  if (result.url.startsWith('file:')) checkPath(fileURLToPath(result.url));
  return result;
} });

// Vitest may ask the installer about an environment (e.g. jsdom). Check its
// entry without loading it. Missing packages fail instead of prompting npm.
export async function ensureInstalled(id) {
  const name = packageName(id);
  if (!name || name !== id) throw Error('Unsupported Vitest package');
  const project = join(process.cwd(), 'package.json');
  checkPath(createRequire(resolutionBase(name, project) ?? project).resolve(id));
  return true;
}

// Resolve through Vite rather than forcing CommonJS entry points. In particular
// Solid's browser/development conditional exports differ from its Node exports.
export const preparedImports = {
  name: 'managed-check-imports',
  enforce: 'pre',
  // Vite normally forces deduped packages back to the project root even if
  // the importer points into the approved tree. Keep that for local copies.
  config: { order: 'post', handler(config) {
    if (config.resolve?.dedupe) {
      const project = join(process.cwd(), 'package.json');
      config.resolve.dedupe = config.resolve.dedupe.filter(id => {
        const name = packageName(id);
        return !name || resolutionBase(name, project) !== modules;
      });
    }
  } },
  async resolveId(id, importer, options) {
    const name = packageName(id);
    if (!name || !importer || !isAbsolute(importer)) return;
    const from = importer.split('?', 1)[0];
    if (!inside(root, from) && !inside(modules, from)) return;
    const base = resolutionBase(name, from) ?? importer;
    const result = await this.resolve(id, base, { ...options, skipSelf: true });
    if (result && isAbsolute(result.id)) checkPath(result.id.split('?', 1)[0]);
    return result;
  },
};
