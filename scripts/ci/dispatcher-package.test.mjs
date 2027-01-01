import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { deploymentConfig, verifySdkTree, verifySdkGraph } from './dispatcher-package.mjs';

const base = {
  name: 'enterprise-example', main: 'src/index.ts', compatibility_date: '2026-02-05', compatibility_flags: ['nodejs_compat'],
  migrations: [{ tag: 'v1', new_sqlite_classes: ['container'] }, { tag: 'v2', new_classes: ['timekeeper'] },
    { tag: 'v3', new_sqlite_classes: ['OperatorRegistry'] }, { tag: 'v4', new_sqlite_classes: ['OperatorActivity'] }],
  durable_objects: { bindings: [{ name: 'CONTAINER', class_name: 'container' }, { name: 'TIMEKEEPER', class_name: 'timekeeper' },
    { name: 'OPERATOR_REGISTRY', class_name: 'OperatorRegistry' }, { name: 'OPERATOR_ACTIVITY', class_name: 'OperatorActivity' }] },
  worker_loaders: [{ binding: 'LOADER' }], assets: { run_worker_first: true, binding: 'ASSETS' },
  vpc_networks: [{ binding: 'EGRESS', network_id: 'cf1:network', remote: true }], limits: { subrequests: 100000 },
  containers: [{ class_name: 'container', image: 'registry.invalid/app:123' }], triggers: { crons: ['*/15 * * * *'] },
  kv_namespaces: [{ binding: 'KV', id: 'kv1' }], d1_databases: [{ binding: 'USAGE_DB', database_id: 'db1' }],
  vars: { ONBOARDING_LANDING_PAGE: 'inactive' }, routes: [{ pattern: 'example.test/*' }],
};
const built = { name: base.name, compatibilityDate: '2026-04-01',
  compatibilityFlags: ['nodejs_compat', 'no_websocket_standard_binary_type', 'no_websocket_close_reason_byte_limit'],
  exports: { FlueOperatorAgent: { type: 'durable-object', storage: 'sqlite' } }, manifest: { mainModule: 'entry.js' } };

test('REQ-OPERATOR-229: uploader retains environment bindings, legacy KV and assets with only one additive SQLite migration', () => {
  const candidate = deploymentConfig(structuredClone(base), built);
  assert.deepEqual(candidate, { ...base, main: 'src/.cloudflare/output/v1/workers/default/bundle/entry.js',
    compatibility_date: built.compatibilityDate, compatibility_flags: built.compatibilityFlags,
    migrations: [...base.migrations, { tag: 'v5', new_sqlite_classes: ['FlueOperatorAgent'] }],
    rules: [{ type: 'ESModule', globs: ['**/*.js', '**/*.mjs'], fallthrough: true }] });
});

test('refuses namespace, generation, compatibility or input config drift before upload', () => {
  for (const change of [
    (config, output) => { output.name = 'another'; },
    (config, output) => { output.manifest.mainModule = '../another.js'; },
    (config, output) => { output.compatibilityFlags.pop(); },
    (config, output) => { output.exports.FlueOperatorAgent.storage = 'kv'; },
    config => { config.assets.run_worker_first = false; },
    config => { config.worker_loaders = []; },
    config => { config.durable_objects.bindings.push({ name: 'EXTRA', class_name: 'FlueOperatorAgent' }); },
    config => { config.migrations[1] = { tag: 'v2', new_sqlite_classes: ['timekeeper'] }; },
    config => { config.rules = []; },
    config => { config.exports = {}; },
  ]) {
    const inputs = structuredClone([base, built]);
    change(...inputs);
    assert.throws(() => deploymentConfig(...inputs));
  }
});

test('published SDK tree cannot acquire a replacement, added chunk, symlink or missing entry', t => {
  const root = mkdtempSync(join(tmpdir(), 'sdk-input-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const hash = data => createHash('sha256').update(data).digest('hex');
  const manifest = JSON.stringify({ name: 'agents', version: '1.0.0' });
  mkdirSync(join(root, 'dist'));
  writeFileSync(join(root, 'package.json'), manifest);
  const entry = join(root, 'dist', 'index.js');
  const verify = () => verifySdkTree(root, 'agents', { version: '1.0.0', sha256: hash(`${hash('original')}  dist/index.js\n${hash(manifest)}  package.json\n`) });
  assert.throws(verify);
  writeFileSync(entry, 'substitution');
  assert.throws(verify);
  writeFileSync(entry, 'original');
  verify();
  const extra = join(root, 'dist', 'helper.js');
  writeFileSync(extra, 'additional');
  assert.throws(verify);
  rmSync(extra);
  symlinkSync(entry, extra);
  assert.throws(verify);
});

test('a generated Worker may not resolve a second SDK or omit the actual shared runtime', () => {
  const graph = ['agents', '@flue/runtime', '@earendil-works/pi-durable', '@earendil-works/pi-ai']
    .map(name => `${process.cwd()}/node_modules/${name}/dist/index.js`);
  verifySdkGraph(graph);
  assert.throws(() => verifySdkGraph(graph.slice(1)));
  assert.throws(() => verifySdkGraph([...graph, `${process.cwd()}/node_modules/other/node_modules/agents/index.js`]));
});
