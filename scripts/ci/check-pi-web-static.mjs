import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const output = process.argv[2];
const html = readFileSync('node_modules/@jmfederico/pi-web/dist/client/index.html', 'utf8');
const { version, modules } = JSON.parse(readFileSync(join(output, 'manifest.json'), 'utf8'));
assert.match(version, /^[a-f0-9]{64}$/);
assert.ok(html.includes(`data-pi-build="${version}"`));
const root = `/api/pi-client/${version}/`;
const scopes = JSON.parse(html.match(/<script type="importmap">([^<]+)<\/script>/)[1]).scopes;
const icu = 'pi-web-dependencies/icu/';
for (const [name, path] of Object.entries(scopes[`./${icu}`])) {
  assert.equal(scopes[root + icu][name], root + path.slice(2));
  assert.ok(modules.includes(root + path.slice(2)));
}
assert.equal(new Set(modules).size, 11);
for (const path of modules) {
  assert.ok(path.startsWith(root));
  const module = readFileSync(join(output, path.slice('/api/pi-client/'.length)), 'utf8');
  assert.ok(module.length > 0);
  for (const [, dependency] of module.matchAll(/["'`](\.\.?\/[^"'`\s]+\.js)["'`]/g)) {
    assert.ok(modules.includes(new URL(dependency, `https://example.org${path}`).pathname), dependency);
  }
}
