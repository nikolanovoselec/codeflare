import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';

// SHA-256 of sorted "<file SHA-256>  <relative name>\n" rows for every regular
// file under package/ in each npm tarball, after checking its lockfile SHA-512.
// A version bump must re-audit these original inputs, not hash node_modules.
const trees = {
  '@earendil-works/chord': 'c03d8e469ab453d85f07f16444591ee5fc91a884722d54a1b469151f81e698fc',
  '@earendil-works/pi-ai': 'b62248d5d7b04354484cf7404ae77f4d10f79639085863f42c12a52349d545df',
  '@earendil-works/pi-codemode': '726ae02041eab5a50139a2bc60d72237e1e9544aef4ad8d371d136ca73e8bac3',
  '@earendil-works/pi-durable': 'a0cae9b96cf294e0fab2eb824638028d979b60b50dd11c4ae36949164f227752',
  '@earendil-works/pi-images': 'a5c7aaa215b998b6d4a91b64a1c8d2cd91409840314e78d169a7845380ff2d05',
  '@earendil-works/pi-mcp': 'dac1e30c20299e82a09d2b6cf940e888199bf26425c4e4585bfb3514ae90d4b5',
  '@earendil-works/pi-schema': 'cfffc928d5cc281996707f51735b6ce31eabeacb48c11d9b86ca8b6acdf57dab',
  '@earendil-works/pi-telemetry': 'a284de65e4e1e694ea9f5ae07c6e02432646c8bd9247838d22106e0ffb6bb73f',
  '@flue/runtime': 'c4290910d06481bdaa2a2239fcb63619678584c042290dc9aa1ab13ba3b44e51',
  '@flue/sdk': '467a88228295552c8dcdc6792496ffe99fd5b4c14343e7068cabe5a466d1d584',
  '@flue/vite': 'db2bf0dcc5ad4fcfdc8ee5766a7cf6493b0c7e39a7841deedb435022d8c2e17c',
  agents: 'd0e1dd96b0707126d598fda8299a5c596a31963f6b0a83fa9fe52b852dd3f6dd',
};
const sdkName = /(?:^|\/)node_modules\/(agents|@(?:flue|earendil-works)\/[^/]+)(?:\/|$)/;
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

export function verifySdkTree(root, name, pin) {
  assert.equal(realpathSync(root), resolve(root), `Redirected SDK: ${name}`);
  const paths = [];
  function collect(dir) {
    for (const child of readdirSync(join(root, dir))) {
      if (child === 'node_modules') continue; // npm's separate dependency trees
      const path = join(dir, child);
      const stat = lstatSync(join(root, path));
      if (stat.isDirectory()) collect(path);
      else {
        assert.ok(stat.isFile(), `Unexpected SDK entry: ${name}/${path}`);
        paths.push(path);
      }
    }
  }
  collect('');
  const rows = paths.sort().map(path => `${sha256(readFileSync(join(root, path)))}  ${path}\n`);
  assert.equal(sha256(rows.join('')), pin.sha256, `Unverified SDK files: ${name}`);
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  assert.equal(manifest.name, name);
  assert.equal(manifest.version, pin.version, `Unexpected SDK version: ${name}`);
}

export function verifyInstalledSdk() {
  const { packages } = JSON.parse(readFileSync('package-lock.json', 'utf8'));
  const expected = Object.keys(trees).map(name => `node_modules/${name}`);
  const actual = Object.keys(packages).filter(path => /(?:^|\/)node_modules\/(agents|@(?:flue|earendil-works)\/[^/]+)$/.test(path));
  assert.deepEqual(actual.sort(), expected.sort(), 'Unexpected SDK installation');
  for (const [name, sha256] of Object.entries(trees)) {
    const path = `node_modules/${name}`;
    const version = name === 'agents' ? '0.35.1' : name.startsWith('@flue/') ? '3.0.0-beta.4'
      : name === '@earendil-works/pi-images' ? '0.1.1' : '1.8.0';
    assert.equal(packages[path].version, version, name);
    verifySdkTree(path, name, { version, sha256 });
  }
}

/** Inspect the bundler's actual module paths, not just npm's dependency graph. */
export function verifySdkGraph(ids) {
  const seen = new Set();
  for (const id of ids) {
    if (id.startsWith('\0')) continue; // Bundler virtual modules, not file reads
    const name = id.match(sdkName)?.[1];
    if (!name) continue;
    assert.ok(Object.hasOwn(trees, name) && id.startsWith(`${resolve('node_modules', name)}/`), `Unverified SDK resolution: ${id}`);
    seen.add(name);
  }
  for (const name of ['agents', '@flue/runtime', '@earendil-works/pi-ai', '@earendil-works/pi-durable']) {
    assert.ok(seen.has(name), `Missing SDK input: ${name}`);
  }
}

export const directory = 'src/.cloudflare/output/v1/workers/default';

/** Wrangler remains authoritative for all deployment settings and migrations.
 * Do not pass the build-only exports map or synthesize an environment binding. */
export function deploymentConfig(base, built) {
  assert.equal(base.main, 'src/index.ts');
  assert.equal(base.compatibility_date, '2026-02-05');
  assert.deepEqual(base.compatibility_flags, ['nodejs_compat']);
  assert.equal(base.exports, undefined);
  assert.equal(base.rules, undefined);
  assert.match(built.manifest.mainModule, /^[\w.-]+\.m?js$/);
  assert.equal(built.name, base.name);
  assert.equal(built.compatibilityDate, '2026-04-01');
  assert.deepEqual(built.compatibilityFlags, [
    ...base.compatibility_flags, 'no_websocket_standard_binary_type', 'no_websocket_close_reason_byte_limit',
  ]);
  const agent = built.exports.FlueOperatorAgent;
  assert.equal(agent.type, 'durable-object');
  assert.equal(agent.storage, 'sqlite');
  assert.ok(!agent.state || agent.state === 'created');
  assert.deepEqual(base.migrations, [
    { tag: 'v1', new_sqlite_classes: ['container'] }, { tag: 'v2', new_classes: ['timekeeper'] },
    { tag: 'v3', new_sqlite_classes: ['OperatorRegistry'] }, { tag: 'v4', new_sqlite_classes: ['OperatorActivity'] },
  ]);
  assert.deepEqual(base.durable_objects.bindings, [
    { name: 'CONTAINER', class_name: 'container' }, { name: 'TIMEKEEPER', class_name: 'timekeeper' },
    { name: 'OPERATOR_REGISTRY', class_name: 'OperatorRegistry' }, { name: 'OPERATOR_ACTIVITY', class_name: 'OperatorActivity' },
  ]);
  assert.ok(base.worker_loaders.some(loader => loader.binding === 'LOADER'));
  assert.equal(base.assets.run_worker_first, true);
  return {
    ...base, main: `${directory}/bundle/${built.manifest.mainModule}`,
    compatibility_date: built.compatibilityDate, compatibility_flags: built.compatibilityFlags,
    migrations: [...base.migrations, { tag: 'v5', new_sqlite_classes: ['FlueOperatorAgent'] }],
    rules: [{ type: 'ESModule', globs: ['**/*.js', '**/*.mjs'], fallthrough: true }],
  };
}
