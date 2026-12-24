// Both artifacts derive their identity from the same locked, prepared browser bytes.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { resolve } from 'import-meta-resolve';
import { installedBrowserModules } from './node_modules/@jmfederico/pi-web/dist/server/installedBrowserModules.js';

const root = new URL('./node_modules/@jmfederico/pi-web/dist/', import.meta.url);
const index = new URL('client/index.html', root);
const document = readFileSync(index, 'utf8');
const assets = new URL('client/assets/', root);
const files = new Map();
for (const name of readdirSync(assets).sort()) {
  if (!/^(?:index|main|styles|vendor-editor-core|vendor-editor-languages)-[\w-]+\.js$/.test(name)) continue;
  if (!document.includes(`"./assets/${name}"`)) throw new Error('Unexpected Pi Web entry');
  files.set(`assets/${name}`, readFileSync(new URL(name, assets)));
}
const owner = new URL('server/installedClientAssetRoutes.js', root).href;
for (const { path, entry, parent } of installedBrowserModules) {
  if (!/^pi-web-dependencies\/(?:icu\/(?:@formatjs\/)?)?[\w.-]+\.js$/.test(path)) throw new Error('Unexpected dependency');
  files.set(path, readFileSync(new URL(resolve(entry, parent ? resolve(parent, owner) : owner))));
}
if (files.size !== 11 || !document.includes('data-codeflare-transcript-readiness')) throw new Error('Incomplete Pi Web client');
const hash = createHash('sha256').update(document);
for (const [path, bytes] of files) hash.update(JSON.stringify([path, bytes.length])).update(bytes);
const version = hash.digest('hex');
const prefix = `/api/pi-client/${version}/`;
const output = process.argv[2];
if (output) {
  for (const [path, bytes] of files) {
    const file = join(output, version, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, bytes);
  }
  writeFileSync(join(output, 'manifest.json'), JSON.stringify({ version, modules: [...files.keys()].map(path => prefix + path) }));
} else {
  // Keep the scoped map and links usable across staggered Worker/image rollouts.
  const updated = document.replace(/<script type="importmap">([^<]+)<\/script>/, (_, raw) => {
    const map = JSON.parse(raw);
    const scope = './pi-web-dependencies/icu/';
    map.scopes[prefix + scope.slice(2)] = Object.fromEntries(Object.entries(map.scopes[scope])
      .map(([key, path]) => [key, prefix + path.slice(2)]));
    return `<script type="importmap">${JSON.stringify(map)}</script>`;
  });
  if (updated === document) throw new Error('Missing scoped Pi Web import map');
  writeFileSync(index, updated.replace('<html ', `<html data-pi-build="${version}" `));
}
