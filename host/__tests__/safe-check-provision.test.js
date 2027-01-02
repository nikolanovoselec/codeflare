import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  closeSync, existsSync, fstatSync, futimesSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync,
  renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync,
} from 'node:fs';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { dirname, join, relative } from 'node:path';
import { test } from 'node:test';
import { planChecks, prepareChecks, findPrepared } from '../../image/safe-checks/provision.mjs';

function project(t, name) {
  const dir = mkdtempSync('/tmp/check-project-');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  if (name) for (const file of ['package.json', 'package-lock.json']) {
    writeFileSync(join(dir, file), readFileSync(new URL(`../../${name}/${file}`, import.meta.url)));
  }
  return dir;
}
const json = (dir, name, data) => writeFileSync(join(dir, name), JSON.stringify(data));
const read = (dir, name) => JSON.parse(readFileSync(join(dir, name), 'utf8'));

// A harmless package with a tripwire script. No registry access or package manager.
function lockedFixture(t) {
  const dir = project(t);
  const src = project(t);
  mkdirSync(join(src, 'package'));
  const marker = join(dir, 'should-not-run');
  json(src, 'package/package.json', { name: 'yaml', version: '2.9.1', scripts: { postinstall: `touch ${marker}` } });
  writeFileSync(join(src, 'package/index.js'), 'module.exports = {};');
  const bytes = execFileSync('tar', ['-czf', '-', 'package'], { cwd: src });
  const manifest = { devDependencies: { yaml: '2.9.1' }, scripts: { postinstall: `touch ${marker}` } };
  const entry = { version: '2.9.1', resolved: 'https://registry.npmjs.org/yaml/-/yaml-2.9.1.tgz',
    integrity: `sha512-${createHash('sha512').update(bytes).digest('base64')}` };
  json(dir, 'package.json', manifest);
  json(dir, 'package-lock.json', { lockfileVersion: 3, packages: { '': manifest, 'node_modules/yaml': entry } });
  return { dir, bytes, marker };
}

test('REQ-AGENT-369: detects Workers and Solid test packages without loading project code or requesting unrelated tools', async t => {
  for (const [name, required, excluded] of [
    ['.', ['vitest', 'wrangler', '@cloudflare/vitest-plugin', 'agents', 'esbuild'], ['jsdom', 'knip', 'oxlint']],
    ['web-ui', ['vitest', '@solidjs/vite-plugin', '@solidjs/testing-library', 'jsdom', 'vitest-jest-dom'], ['wrangler', 'knip', 'oxlint']],
  ]) {
    const dir = project(t, name);
    writeFileSync(join(dir, 'vitest.config.ts'), 'throw Error("never evaluate config during planning")');
    const before = readdirSync(dir);
    const plan = await planChecks(dir, 'vitest');
    assert.equal(plan.ready, false);
    assert.ok(plan.peakMiB > 0 && plan.freeMiB > 0);
    for (const dep of required) assert.ok(plan.tools.some(x => x.startsWith(`${dep}@`)), dep);
    for (const dep of excluded) assert.ok(!plan.tools.some(x => x.startsWith(`${dep}@`)), dep);
    assert.deepEqual(plan.edits, []);
    assert.deepEqual(readdirSync(dir), before);
    assert.equal(await findPrepared(dir, 'vitest'), undefined);
  }
});

test('REQ-AGENT-369: proposes missing repository declarations and locks without changing tracked files before consent', async t => {
  const dir = project(t);
  json(dir, 'package.json', { name: 'tiny', private: true, scripts: { start: 'existing' } });
  const plan = await planChecks(dir, 'vitest');
  assert.deepEqual(plan.edits.sort(), ['package-lock.json', 'package.json']);
  assert.equal(read(dir, 'package.json').devDependencies, undefined);
  assert.equal(existsSync(join(dir, 'package-lock.json')), false);
  await assert.rejects(prepareChecks(plan, undefined, async () => { throw Error('offline'); }), /offline/);
  assert.equal(read(dir, 'package.json').devDependencies, undefined);
  assert.deepEqual(readdirSync(dir), ['package.json']);
});

test('REQ-AGENT-369: standalone checks need no repository writes and reject unspecified tools', async t => {
  const dir = project(t);
  for (const mode of ['shellcheck', 'actionlint', 'oxlint', 'biome', 'prettier', 'yaml', 'ts-syntax', 'vitest']) {
    const plan = await planChecks(dir, mode);
    assert.deepEqual(plan.edits, []);
    assert.ok(plan.tools.length > 0 && plan.peakMiB > 0, mode);
  }
  for (const mode of ['install', 'postinstall', 'https://example.com', '--global', 'constructor', '../other']) {
    await assert.rejects(planChecks(dir, mode));
  }
  assert.deepEqual(readdirSync(dir), []);
});

test('REQ-AGENT-369: prepared tools are project-bound, script-free, reusable and confined to disk-backed /tmp', async t => {
  const { dir, bytes, marker } = lockedFixture(t);
  const plan = await planChecks(dir, 'yaml');
  const prefix = await prepareChecks(plan, undefined, async () => bytes);
  assert.match(prefix, /^\/tmp\/[^/]+\//);
  t.after(() => rmSync(prefix, { recursive: true, force: true }));
  assert.equal(read(prefix, 'node_modules/yaml/package.json').version, '2.9.1');
  assert.equal(await findPrepared(dir, 'yaml'), prefix);
  assert.equal((await planChecks(dir, 'yaml')).ready, true);
  assert.equal(await findPrepared(project(t), 'yaml'), undefined);
  assert.equal(existsSync(marker), false);
  assert.deepEqual(readdirSync(dir).sort(), ['package-lock.json', 'package.json']);
  json(dir, 'package.json', { ...read(dir, 'package.json'), name: 'changed' });
  assert.equal(await findPrepared(dir, 'yaml'), undefined);
});

test('REQ-AGENT-369: Node test imports use approved packages, prefer local exports and reject outside links', async t => {
  const { dir, bytes } = lockedFixture(t);
  const plan = await planChecks(dir, 'node-test');
  const prefix = await prepareChecks(plan, undefined, async () => bytes);
  t.after(() => rmSync(prefix, { recursive: true, force: true }));
  const loader = new URL('../../image/safe-checks/node-imports.mjs', import.meta.url);
  loader.searchParams.set('root', dir);
  loader.searchParams.set('prefix', prefix);
  const script = join(dir, 'imports.mjs');
  writeFileSync(script, `import { createRequire } from 'node:module';
    import parser from 'yaml';
    const common = createRequire(import.meta.url)('yaml');
    console.log(JSON.stringify([parser, common]));`);
  const run = () => JSON.parse(execFileSync(process.execPath, ['--import', loader.href, script], { cwd: dir, encoding: 'utf8', stdio: 'pipe' }));
  assert.deepEqual(run(), [{}, {}]);
  assert.equal(existsSync(join(dir, 'node_modules')), false);
  mkdirSync(join(dir, 'node_modules/yaml'), { recursive: true });
  writeFileSync(join(dir, 'node_modules/yaml/index.js'), 'module.exports = "project";');
  assert.deepEqual(run(), ['project', 'project']);
  const outside = project(t);
  writeFileSync(join(outside, 'index.js'), 'throw Error("unapproved code ran");');
  symlinkSync(outside, join(dir, 'node_modules/other'));
  writeFileSync(script, "import 'other';");
  assert.throws(run, /outside the repository/);
});

test('REQ-AGENT-369: stale or cancelled approval and corrupt archives never publish a tool', async t => {
  const { dir } = lockedFixture(t);
  const plan = await planChecks(dir, 'yaml');
  await assert.rejects(prepareChecks(plan, AbortSignal.abort(), async () => { throw Error('unexpected download'); }), /abort/i);
  await assert.rejects(prepareChecks(plan, undefined, async () => Buffer.from('tampered')), /integrity|digest/i);
  assert.equal(await findPrepared(dir, 'yaml'), undefined);
  json(dir, 'package.json', { ...read(dir, 'package.json'), name: 'changed' });
  await assert.rejects(prepareChecks(plan, undefined, async () => { throw Error('unexpected download'); }), /changed|stale/i);
  assert.equal(await findPrepared(dir, 'yaml'), undefined);
});

test('REQ-AGENT-369: rejects unsafe sources, lock escapes, symlinked project inputs and incompatible pins before provisioning', async t => {
  const { dir } = lockedFixture(t);
  const lock = read(dir, 'package-lock.json');
  const data = lock.packages['node_modules/yaml'];
  for (const override of [{ resolved: 'file:../../unsafe' }, { resolved: 'https://registry.npmjs.org.evil.example/yaml/-/yaml-2.9.1.tgz' },
    { resolved: 'https://registry.npmjs.org/a/-/a-2.9.1.tgz' }, { version: '3.0.0' }, { integrity: 'sha512-not-a-pin' },
    { link: true }, { dependencies: { '../escape': '1' } }]) {
    json(dir, 'package-lock.json', { ...lock, packages: { ...lock.packages, 'node_modules/yaml': { ...data, ...override } } });
    await assert.rejects(planChecks(dir, 'yaml'));
  }
  rmSync(join(dir, 'package-lock.json'));
  symlinkSync(join(dir, 'package.json'), join(dir, 'package-lock.json'));
  await assert.rejects(planChecks(dir, 'yaml'));
});

test('REQ-AGENT-369: a matching project installation is reused and does not request space', async t => {
  const { dir } = lockedFixture(t);
  mkdirSync(join(dir, 'node_modules/yaml'), { recursive: true });
  json(dir, 'node_modules/yaml/package.json', { name: 'yaml', version: '2.9.1' });
  writeFileSync(join(dir, 'node_modules/yaml/index.js'), 'throw Error("never load installed code during the offer")');
  const plan = await planChecks(dir, 'yaml');
  assert.equal(plan.ready, true);
  assert.equal(plan.peakMiB, 0);
  assert.deepEqual(plan.edits, []);
});

test('REQ-AGENT-369: missing Workers and Solid test configuration is disclosed; ordinary Node needs no tools', async t => {
  for (const [name, want] of [['.', '@cloudflare/vitest-plugin'], ['web-ui', '@solidjs/vite-plugin']]) {
    const dir = project(t, name);
    const plan = await planChecks(dir, 'vitest');
    assert.deepEqual(plan.edits, ['vitest.config.mjs']);
    assert.ok(plan.tools.some(item => item.startsWith(`${want}@`)));
    assert.equal(existsSync(join(dir, 'vitest.config.mjs')), false);
  }
  const dir = project(t);
  const plan = await planChecks(dir, 'node-test');
  assert.equal(plan.ready, true);
  assert.equal(plan.peakMiB, 0);
});

test('REQ-AGENT-369: a changed lock during extraction cannot publish stale tools', async t => {
  const { dir, bytes } = lockedFixture(t);
  const plan = await planChecks(dir, 'yaml');
  await assert.rejects(prepareChecks(plan, undefined, async () => {
    const lock = read(dir, 'package-lock.json');
    json(dir, 'package-lock.json', { ...lock, name: 'changed' });
    return bytes;
  }), /changed|stale/i);
  assert.equal(await findPrepared(dir, 'yaml'), undefined);
});

test('REQ-AGENT-369: refuses links in a correctly pinned archive and leaves existing files untouched', async t => {
  const { dir } = lockedFixture(t);
  const src = project(t);
  mkdirSync(join(src, 'package'));
  json(src, 'package/package.json', { name: 'yaml', version: '2.9.1' });
  symlinkSync(join(dir, 'package.json'), join(src, 'package/index.js'));
  const bytes = execFileSync('tar', ['-czf', '-', 'package'], { cwd: src });
  const lock = read(dir, 'package-lock.json');
  lock.packages['node_modules/yaml'].integrity = `sha512-${createHash('sha512').update(bytes).digest('base64')}`;
  json(dir, 'package-lock.json', lock);
  const before = readFileSync(join(dir, 'package.json'));
  const plan = await planChecks(dir, 'yaml');
  await assert.rejects(prepareChecks(plan, undefined, async () => bytes), /archive|link/i);
  assert.deepEqual(readFileSync(join(dir, 'package.json')), before);
  assert.equal(await findPrepared(dir, 'yaml'), undefined);
});

test('REQ-AGENT-369: rejects mismatched declarations and never treats package manager overrides as downloads', async t => {
  const { dir } = lockedFixture(t);
  for (const spec of ['^1.0.0', 'git+https://example.com/a.git', 'https://example.com/archive.tgz', 'file:../project']) {
    json(dir, 'package.json', { devDependencies: { yaml: spec } });
    await assert.rejects(planChecks(dir, 'yaml'));
  }
});

test('REQ-AGENT-369: rejects substituted identities and does not add npm setup to another package manager', async t => {
  const { dir } = lockedFixture(t);
  const lock = read(dir, 'package-lock.json');
  Object.assign(lock.packages['node_modules/yaml'], { name: 'other', resolved: 'https://registry.npmjs.org/other/-/other-2.9.1.tgz' });
  json(dir, 'package-lock.json', lock);
  await assert.rejects(planChecks(dir, 'yaml'));
  const other = project(t);
  json(other, 'package.json', { private: true });
  writeFileSync(join(other, 'pnpm-lock.yaml'), '');
  await assert.rejects(planChecks(other, 'vitest'), /package manager/i);
  assert.deepEqual(readdirSync(other).sort(), ['package.json', 'pnpm-lock.yaml']);
});

test('REQ-AGENT-369: rejects partial manifest input instead of replacing existing metadata', async t => {
  const dir = project(t);
  for (const invalid of [[], null, 'package', { devDependencies: [] }, { optionalDependencies: { keep: '1.0.0' } }]) {
    json(dir, 'package.json', invalid);
    await assert.rejects(planChecks(dir, 'vitest'));
    assert.deepEqual(read(dir, 'package.json'), invalid);
  }
});

test('REQ-AGENT-369: an existing compatible parser is used even without a lock, but no unpinned download is offered', async t => {
  const dir = project(t);
  json(dir, 'package.json', { devDependencies: { yaml: '^2.9.0' } });
  await assert.rejects(planChecks(dir, 'yaml'));
  mkdirSync(join(dir, 'node_modules/yaml'), { recursive: true });
  json(dir, 'node_modules/yaml/package.json', { name: 'yaml', version: '2.9.1' });
  writeFileSync(join(dir, 'node_modules/yaml/index.js'), 'module.exports = {};');
  assert.equal((await planChecks(dir, 'yaml')).ready, true);
});

function archive(t, name, version, source = '', root = 'package', extraRoot) {
  const dir = project(t);
  mkdirSync(join(dir, root));
  json(dir, `${root}/package.json`, { name, version });
  writeFileSync(join(dir, root, 'index.js'), source);
  if (extraRoot) {
    mkdirSync(join(dir, extraRoot));
    writeFileSync(join(dir, extraRoot, 'extra.js'), '');
  }
  const bytes = execFileSync('tar', ['-czf', '-', root, ...(extraRoot ? [extraRoot] : [])], { cwd: dir });
  const entry = { version, resolved: `https://registry.npmjs.org/${name}/-/${name.split('/').at(-1)}-${version}.tgz`,
    integrity: `sha512-${createHash('sha512').update(bytes).digest('base64')}` };
  return { bytes, entry };
}

function installedPackage(dir, name, version, source = '') {
  mkdirSync(join(dir, 'node_modules', name), { recursive: true });
  json(dir, `node_modules/${name}/package.json`, { name, version });
  writeFileSync(join(dir, 'node_modules', name, 'index.js'), source);
}

const offline = async () => assert.fail('unexpected download');

function sharedDependency(t, direct) {
  const { dir, bytes } = lockedFixture(t);
  const plugin = archive(t, 'vite-plugin-example', '1.0.0', 'module.exports = require("yaml") + " plugin";');
  const manifest = { devDependencies: { 'vite-plugin-example': '1.0.0' } };
  if (direct) manifest.devDependencies.yaml = '2.9.1';
  const lock = read(dir, 'package-lock.json');
  lock.packages[''] = manifest;
  lock.packages['node_modules/vite-plugin-example'] = { ...plugin.entry, dependencies: { yaml: '^2.0.0' } };
  json(dir, 'package.json', manifest);
  json(dir, 'package-lock.json', lock);
  return { dir, plugin, yaml: bytes };
}

function runPlugin(dir, prefix) {
  const loader = new URL('../../image/safe-checks/node-imports.mjs', import.meta.url);
  loader.searchParams.set('root', dir);
  loader.searchParams.set('prefix', prefix);
  writeFileSync(join(dir, 'mixed.mjs'), 'import value from "vite-plugin-example"; console.log(value);');
  return execFileSync(process.execPath, ['--import', loader.href, 'mixed.mjs'], { cwd: dir, encoding: 'utf8' }).trim();
}

for (const kind of ['dependencies', 'peerDependencies', 'nested']) {
  test(`REQ-AGENT-369: an installed plugin can load its missing required dependency (${kind})`, async t => {
    const { dir, yaml } = sharedDependency(t, false);
    const lock = read(dir, 'package-lock.json');
    const plugin = 'node_modules/vite-plugin-example';
    if (kind === 'peerDependencies') {
      lock.packages[plugin].peerDependencies = lock.packages[plugin].dependencies;
      delete lock.packages[plugin].dependencies;
    } else if (kind === 'nested') {
      lock.packages[`${plugin}/node_modules/yaml`] = lock.packages['node_modules/yaml'];
      delete lock.packages['node_modules/yaml'];
      installedPackage(dir, 'yaml', '1.0.0', 'throw Error("wrong hoist");');
    }
    json(dir, 'package-lock.json', lock);
    installedPackage(dir, 'vite-plugin-example', '1.0.0', 'module.exports = JSON.stringify(require("yaml"));');
    const plan = await planChecks(dir, 'node-test');
    assert.deepEqual(plan.tools, ['yaml@2.9.1']);
    assert.ok(!plan.ready && plan.peakMiB > 0);
    const prefix = await prepareChecks(plan, undefined, async url => {
      assert.equal(url, 'https://registry.npmjs.org/yaml/-/yaml-2.9.1.tgz');
      return yaml;
    });
    t.after(() => rmSync(prefix, { recursive: true, force: true }));
    assert.equal(runPlugin(dir, await findPrepared(dir, 'node-test')), '{}');
    assert.equal((await planChecks(dir, 'node-test')).ready, true);
    assert.equal(existsSync(join(dir, plugin, 'node_modules')), false);
  });
}

function nestedChild(t, nestedYaml) {
  const { dir, yaml } = sharedDependency(t, false);
  const lock = read(dir, 'package-lock.json');
  const parent = 'node_modules/vite-plugin-example';
  const child = archive(t, 'child', '1.0.0', 'module.exports = require("yaml");');
  lock.packages[parent].dependencies = { child: '1.0.0' };
  lock.packages[`${parent}/node_modules/child`] = { ...child.entry, dependencies: { yaml: '^2.0.0' } };
  if (nestedYaml) {
    lock.packages[parent].dependencies.yaml = '^2.0.0';
    lock.packages[`${parent}/node_modules/yaml`] = lock.packages['node_modules/yaml'];
    delete lock.packages['node_modules/yaml'];
  }
  json(dir, 'package-lock.json', lock);
  installedPackage(dir, 'vite-plugin-example', '1.0.0', 'module.exports = require("child");');
  return { dir, parent: join(dir, parent), child, yaml };
}

test('REQ-AGENT-369: a prepared nested dependency uses its installed sibling before a different hoist', async t => {
  const { dir, parent, child } = nestedChild(t, true);
  installedPackage(parent, 'yaml', '2.9.1', 'module.exports = "sibling";');
  installedPackage(dir, 'yaml', '1.0.0', 'module.exports = "wrong hoist";');
  const plan = await planChecks(dir, 'node-test');
  assert.deepEqual(plan.tools, ['child@1.0.0']);
  const prefix = await prepareChecks(plan, undefined, async () => child.bytes);
  t.after(() => rmSync(prefix, { recursive: true, force: true }));
  assert.equal(runPlugin(dir, prefix), 'sibling');
});

test('REQ-AGENT-369: an untracked sibling cannot shadow a prepared child during setup or reuse', async t => {
  const { dir, parent, child } = nestedChild(t, false);
  installedPackage(dir, 'yaml', '2.9.1', 'module.exports = "hoist";');
  const plan = await planChecks(dir, 'node-test');
  const prefix = await prepareChecks(plan, undefined, async () => child.bytes);
  t.after(() => rmSync(prefix, { recursive: true, force: true }));
  assert.equal(runPlugin(dir, await findPrepared(dir, 'node-test')), 'hoist');
  installedPackage(parent, 'yaml', '1.0.0', 'module.exports = "untracked";');
  await assert.rejects(findPrepared(dir, 'node-test'), /conflict/i);
  rmSync(prefix, { recursive: true });
  await assert.rejects(planChecks(dir, 'node-test'), /conflict/i);
});

test('REQ-AGENT-369: a prepared child switches to a new compatible sibling without selecting the hoist', async t => {
  const { dir, parent, child, yaml } = nestedChild(t, true);
  installedPackage(dir, 'yaml', '1.0.0', 'module.exports = "wrong hoist";');
  const plan = await planChecks(dir, 'node-test');
  const prefix = await prepareChecks(plan, undefined, async url => url === child.entry.resolved ? child.bytes : yaml);
  t.after(() => rmSync(prefix, { recursive: true, force: true }));
  assert.equal(runPlugin(dir, prefix), '{}');
  installedPackage(parent, 'yaml', '2.9.1', 'module.exports = "sibling";');
  assert.equal(runPlugin(dir, await findPrepared(dir, 'node-test')), 'sibling');
});

test('REQ-AGENT-369: an incompatible nested copy cannot shadow a missing locked dependency', async t => {
  const { dir } = sharedDependency(t, false);
  installedPackage(dir, 'vite-plugin-example', '1.0.0');
  installedPackage(join(dir, 'node_modules/vite-plugin-example'), 'yaml', '1.0.0');
  await assert.rejects(planChecks(dir, 'node-test'), /conflict/i);
});

test('REQ-AGENT-369: a mixed project downloads and budgets only missing packages, including shared dependencies', async t => {
  const { dir, plugin } = sharedDependency(t, true);
  const empty = await planChecks(dir, 'node-test');
  installedPackage(dir, 'yaml', '2.9.1', 'module.exports = "local";');
  const plan = await planChecks(dir, 'node-test');
  assert.deepEqual(plan.tools, ['vite-plugin-example@1.0.0']);
  assert.ok(plan.peakMiB > 0 && plan.peakMiB < empty.peakMiB);
  await assert.rejects(prepareChecks(empty, undefined, offline), /changed/i);
  const prefix = await prepareChecks(plan, undefined, async url => {
    assert.equal(url, plugin.entry.resolved);
    return plugin.bytes;
  });
  t.after(() => rmSync(prefix, { recursive: true, force: true }));
  assert.equal(runPlugin(dir, prefix), 'local plugin');
  assert.deepEqual(readdirSync(join(dir, 'node_modules')), ['yaml']);
  assert.equal((await planChecks(dir, 'node-test')).ready, true);
});

test('REQ-AGENT-369: a prepared plugin switches to a newly installed compatible project dependency', async t => {
  const { dir, plugin, yaml } = sharedDependency(t, true);
  const plan = await planChecks(dir, 'node-test');
  const prefix = await prepareChecks(plan, undefined, async url => url === plugin.entry.resolved ? plugin.bytes : yaml);
  t.after(() => rmSync(prefix, { recursive: true, force: true }));
  assert.equal(runPlugin(dir, prefix), '[object Object] plugin');
  installedPackage(dir, 'yaml', '2.9.1', 'module.exports = "local";');
  assert.equal((await planChecks(dir, 'node-test')).ready, true);
  assert.equal(await findPrepared(dir, 'node-test'), prefix);
  assert.equal(runPlugin(dir, prefix), 'local plugin');
});

test('REQ-AGENT-369: a prepared plugin no longer qualifies if its shared project dependency disappears', async t => {
  const { dir, plugin } = sharedDependency(t, false);
  installedPackage(dir, 'yaml', '2.9.1');
  const plan = await planChecks(dir, 'node-test');
  const prefix = await prepareChecks(plan, undefined, async () => plugin.bytes);
  t.after(() => rmSync(prefix, { recursive: true, force: true }));
  assert.equal(await findPrepared(dir, 'node-test'), prefix);
  rmSync(join(dir, 'node_modules/yaml'), { recursive: true });
  await assert.rejects(planChecks(dir, 'node-test'), /changed|incomplete/i);
  await assert.rejects(findPrepared(dir, 'node-test'), /changed|incomplete/i);
  installedPackage(dir, 'yaml', '1.0.0');
  await assert.rejects(findPrepared(dir, 'node-test'), /conflict/i);
  installedPackage(dir, 'yaml', '2.9.1');
  assert.equal(await findPrepared(dir, 'node-test'), prefix);
});

// Abort after the real staged write or the named file's publication, before
// control returns to setup. No timers or races with the filesystem watcher.
async function cancelOnWrite(t, dir, file, plan, fetchArchive, beforeAbort, expected = { name: 'AbortError' }) {
  const controller = new AbortController();
  const operation = file ? 'link' : 'writeFile';
  const perform = fs[operation];
  const hook = t.mock.method(fs, operation, async (source, destination, ...args) => {
    await perform(source, destination, ...args);
    if (controller.signal.aborted || (file && destination !== join(dir, file))) return;
    beforeAbort?.(file ? destination : await fs.realpath(`/proc/self/fd/${source.fd}`));
    controller.abort();
  });
  syncBuiltinESMExports();
  try {
    await assert.rejects(prepareChecks(plan, controller.signal, fetchArchive), expected);
    assert.equal(controller.signal.aborted, true);
  } finally {
    hook.mock.restore();
    syncBuiltinESMExports();
  }
}

function installReviewedPackages(dir, packages) {
  for (const [path, entry] of Object.entries(packages)) {
    if (!path) continue;
    mkdirSync(join(dir, path), { recursive: true });
    json(dir, `${path}/package.json`, { name: entry.name ?? path.split('node_modules/').at(-1), version: entry.version });
  }
}

async function manifestAndLockEdits(t) {
  const dir = project(t);
  const original = '{ "name": "existing" }\n';
  writeFileSync(join(dir, 'package.json'), original);
  installReviewedPackages(dir, read(project(t, '.'), 'package-lock.json').packages);
  const plan = await planChecks(dir, 'vitest');
  assert.deepEqual(plan.edits, ['package.json', 'package-lock.json']);
  assert.deepEqual(plan.tools, []);
  return { dir, original, plan };
}

test('REQ-AGENT-369: cancellation during approved edits restores the original manifest and removes the new lock', async t => {
  const { dir, original, plan } = await manifestAndLockEdits(t);
  await cancelOnWrite(t, dir, 'package-lock.json', plan, offline);
  assert.equal(readFileSync(join(dir, 'package.json'), 'utf8'), original);
  assert.deepEqual(readdirSync(dir).sort(), ['node_modules', 'package.json']);
});

test('REQ-AGENT-369: cancellation preserves a replaced lock and target while restoring the manifest', async t => {
  const { dir, original, plan } = await manifestAndLockEdits(t);
  const target = join(project(t), 'user-lock');
  writeFileSync(target, 'user data');
  await cancelOnWrite(t, dir, 'package-lock.json', plan, offline, path => {
    rmSync(path);
    symlinkSync(target, path);
  });
  assert.equal(await fs.readlink(join(dir, 'package-lock.json')), target);
  assert.equal(readFileSync(target, 'utf8'), 'user data');
  assert.equal(readFileSync(join(dir, 'package.json'), 'utf8'), original);
});

function replaceFile(path, contents) {
  const replacement = `${path}.editor`;
  writeFileSync(replacement, contents);
  const identity = statSync(replacement, { bigint: true }).ino;
  renameSync(replacement, path);
  return identity;
}

for (const name of ['package-lock.json', 'package.json']) {
  test(`REQ-AGENT-369: cancellation preserves an identical regular replacement of ${name}`, async t => {
    const { dir, original, plan } = await manifestAndLockEdits(t);
    const path = join(dir, name);
    let contents, identity;
    await cancelOnWrite(t, dir, 'package-lock.json', plan, offline, () => {
      contents = readFileSync(path, 'utf8');
      identity = replaceFile(path, contents);
    });
    assert.equal(statSync(path, { bigint: true }).ino, identity);
    assert.equal(readFileSync(path, 'utf8'), contents);
    if (name === 'package-lock.json') assert.equal(readFileSync(join(dir, 'package.json'), 'utf8'), original);
    else assert.equal(existsSync(join(dir, 'package-lock.json')), false);
  });
}

for (const timing of ['staging', 'staging an earlier file', 'displacement', 'publication']) {
  test(`REQ-AGENT-369: an editor save of the destination survives ${timing}`, async t => {
    const { dir, original } = await manifestAndLockEdits(t);
    const existingLock = timing === 'staging an earlier file';
    if (existingLock) json(dir, 'package-lock.json', { lockfileVersion: 3, packages: { '': { name: 'existing' } } });
    const plan = await planChecks(dir, 'vitest');
    const before = readdirSync(dir).sort();
    const path = join(dir, existingLock ? 'package-lock.json' : 'package.json');
    const contents = timing === 'publication' ? '{"name":"later save"}' : readFileSync(path, 'utf8');
    let identity;
    const save = () => { identity ??= replaceFile(path, contents); };
    const { writeFile, rename, link } = fs;
    const hooks = [
      t.mock.method(fs, 'writeFile', async (...args) => {
        await writeFile(...args);
        if (timing === 'staging' || existingLock) save();
      }),
      t.mock.method(fs, 'rename', (from, to) => {
        if (timing === 'displacement' && from === path) save();
        return rename(from, to);
      }),
      t.mock.method(fs, 'link', (from, to) => {
        if (timing === 'publication' && to === path) save();
        return link(from, to);
      }),
    ];
    syncBuiltinESMExports();
    try { await assert.rejects(prepareChecks(plan, undefined, offline), /changed|EEXIST/i); }
    finally {
      for (const hook of hooks) hook.mock.restore();
      syncBuiltinESMExports();
    }
    assert.equal(statSync(path, { bigint: true }).ino, identity);
    assert.equal(readFileSync(path, 'utf8'), contents);
    if (existingLock) assert.equal(readFileSync(join(dir, 'package.json'), 'utf8'), original);
    assert.deepEqual(readdirSync(dir).sort(), before);
  });
}

for (const save of [replaceFile, writeFileSync]) test(`REQ-AGENT-369: cancellation cannot delete a replacement of the staged manifest (${save.name})`, async t => {
  const { dir, original, plan } = await manifestAndLockEdits(t);
  let staged;
  await cancelOnWrite(t, dir, undefined, plan, offline, path => {
    staged = path;
    save(path, 'editor data');
  }, error => {
    assert.ok(error.message.includes(staged), 'locate the retained editor data');
    assert.equal(error.cause?.name, 'AbortError');
    return true;
  });
  assert.equal(readFileSync(staged, 'utf8'), 'editor data');
  assert.equal(readFileSync(join(dir, 'package.json'), 'utf8'), original);
  assert.equal(existsSync(join(dir, 'package-lock.json')), false);
});

// Race an editor with the first operation that would remove the lock from
// the project, after any preflight reads, without depending on timer ordering.
async function duringLockRemoval(t, dir, action, run, afterMove) {
  const rename = fs.rename;
  const hook = t.mock.method(fs, 'rename', async (from, to) => {
    if (from !== join(dir, 'package-lock.json')) return rename(from, to);
    action(from);
    await rename(from, to);
    afterMove?.(to);
  });
  syncBuiltinESMExports();
  try { await run(); }
  finally {
    hook.mock.restore();
    syncBuiltinESMExports();
  }
}

for (const when of ['published lock', 'published manifest', 'lock during rollback']) {
  test(`REQ-AGENT-369: cancellation preserves an identical in-place save of the ${when}`, async t => {
    const { dir, original, plan } = await manifestAndLockEdits(t);
    const manifest = join(dir, 'package.json'), lock = join(dir, 'package-lock.json');
    const path = when === 'published manifest' ? manifest : lock;
    let contents, saved;
    const save = () => {
      contents = readFileSync(path);
      const before = statSync(path, { bigint: true });
      writeFileSync(path, contents);
      // Make the rewrite observable even on filesystems with coarse timestamps.
      utimesSync(path, 1700000000, 1700000000);
      saved = statSync(path, { bigint: true });
      assert.equal(saved.ino, before.ino);
      assert.notEqual(saved.mtimeNs, before.mtimeNs);
    };
    if (when === 'lock during rollback') {
      await duringLockRemoval(t, dir, save, () => cancelOnWrite(t, dir, 'package-lock.json', plan, offline));
    } else await cancelOnWrite(t, dir, 'package-lock.json', plan, offline, save);
    const current = statSync(path, { bigint: true });
    assert.equal(current.ino, saved.ino);
    assert.equal(current.mtimeNs, saved.mtimeNs);
    assert.deepEqual(readFileSync(path), contents);
    if (path === lock) assert.equal(readFileSync(manifest, 'utf8'), original);
    else assert.equal(existsSync(lock), false);
  });
}

for (const timing of ['before read', 'during read']) test(`REQ-AGENT-369: cancellation locates a save through an open descriptor after rollback removes the lock (${timing})`, async t => {
  const { dir, original, plan } = await manifestAndLockEdits(t);
  const lock = join(dir, 'package-lock.json');
  let editor, contents, retained;
  const save = () => {
    writeFileSync(editor, contents);
    futimesSync(editor, 1700000000, 1700000000);
  };
  const { unlink, open } = fs;
  const unlinkHook = t.mock.method(fs, 'unlink', async path => {
    await unlink(path);
    // The editor still has the published file open, but only the private link remains.
    if (editor === undefined || retained || fstatSync(editor).nlink !== 1) return;
    retained = join(dirname(path), 'package-lock.json');
    if (timing === 'before read') save();
  });
  const openHook = t.mock.method(fs, 'open', async (path, ...args) => {
    const file = await open(path, ...args);
    if (timing === 'during read' && path === retained) {
      const read = file.read.bind(file);
      t.mock.method(file, 'read', async (...params) => {
        const result = await read(...params);
        save(); // The bytes are already buffered, but verification has not resumed.
        return result;
      });
    }
    return file;
  });
  syncBuiltinESMExports();
  try {
    await cancelOnWrite(t, dir, 'package-lock.json', plan, offline, path => {
      editor = openSync(path, 'r+');
      contents = readFileSync(path);
    }, error => {
      assert.ok(retained && error.message.includes(retained), 'locate the only copy of the saved lock');
      assert.equal(error.cause?.name, 'AbortError');
      return true;
    });
  } finally {
    openHook.mock.restore();
    unlinkHook.mock.restore();
    syncBuiltinESMExports();
    if (editor !== undefined) closeSync(editor);
  }
  assert.deepEqual(readFileSync(retained), contents);
  assert.equal(statSync(retained).mtimeMs, 1700000000000);
  assert.equal(existsSync(lock), false);
  assert.equal(readFileSync(join(dir, 'package.json'), 'utf8'), original);
});

test('REQ-AGENT-369: a lock swapped during rollback survives at its original path', async t => {
  const { dir, original, plan } = await manifestAndLockEdits(t);
  const contents = 'concurrent editor change';
  let identity;
  await duringLockRemoval(t, dir, path => { identity = replaceFile(path, contents); },
    () => cancelOnWrite(t, dir, 'package-lock.json', plan, offline));
  const lock = join(dir, 'package-lock.json');
  assert.equal(statSync(lock, { bigint: true }).ino, identity);
  assert.equal(readFileSync(lock, 'utf8'), contents);
  assert.equal(readFileSync(join(dir, 'package.json'), 'utf8'), original);
  assert.deepEqual(readdirSync(dir).sort(), ['node_modules', 'package-lock.json', 'package.json']);
});

// Report a delayed write error only after the actual descriptor is closed.
async function failingWriterClose(t, name, run) {
  const open = fs.open;
  const hook = t.mock.method(fs, 'open', async (path, flags, ...args) => {
    const file = await open(path, flags, ...args);
    if (path.endsWith(`/${name}`) && String(flags).includes('w')) {
      const close = file.close.bind(file);
      t.mock.method(file, 'close', async () => {
        await close();
        throw Error(`delayed write failure: ${name}`);
      });
    }
    return file;
  });
  syncBuiltinESMExports();
  try { await run(); }
  finally {
    hook.mock.restore();
    syncBuiltinESMExports();
  }
}

for (const probeFails of [false, true]) test(`REQ-AGENT-369: a partial write keeps its cause and independent rollback (probe failure=${probeFails})`, async t => {
  const { dir, original, plan } = await manifestAndLockEdits(t);
  const write = fs.writeFile, failure = Error('lock write failed');
  let staged, prefix;
  const hook = t.mock.method(fs, 'writeFile', async (file, value) => {
    const path = await fs.realpath(`/proc/self/fd/${file.fd}`);
    if (!path.endsWith('/package-lock.json')) return write(file, value);
    staged = path;
    prefix = value.subarray(0, 12);
    await write(file, prefix);
    if (probeFails) t.mock.method(file, 'stat', async () => { throw Error('size unavailable'); });
    throw failure;
  });
  syncBuiltinESMExports();
  try {
    await assert.rejects(prepareChecks(plan, undefined, offline), error => {
      if (probeFails) {
        assert.equal(error.cause, failure);
        assert.match(error.message, /size unavailable/);
        assert.ok(error.message.includes(staged), 'locate the unverified partial file');
      } else assert.equal(error, failure);
      return true;
    });
  } finally {
    hook.mock.restore();
    syncBuiltinESMExports();
  }
  assert.equal(readFileSync(join(dir, 'package.json'), 'utf8'), original);
  assert.equal(existsSync(join(dir, 'package-lock.json')), false);
  if (probeFails) assert.deepEqual(readFileSync(staged), prefix);
  else assert.deepEqual(readdirSync(dir).sort(), ['node_modules', 'package.json']);
});

test('REQ-AGENT-369: a writer close failure undoes otherwise successful edits', async t => {
  const { dir, original, plan } = await manifestAndLockEdits(t);
  await failingWriterClose(t, 'package-lock.json', () => assert.rejects(prepareChecks(plan, undefined, offline), /delayed write failure/));
  assert.equal(readFileSync(join(dir, 'package.json'), 'utf8'), original);
  assert.deepEqual(readdirSync(dir).sort(), ['node_modules', 'package.json']);
});

for (const closeFails of [false, true]) test(`REQ-AGENT-369: rollback never overwrites a second editor save while recovering a swapped lock (close failure=${closeFails})`, async t => {
  const { dir, original, plan } = await manifestAndLockEdits(t);
  const lock = join(dir, 'package-lock.json');
  let saved;
  const recover = () => duringLockRemoval(t, dir, path => replaceFile(path, 'first save'),
    () => cancelOnWrite(t, dir, 'package-lock.json', plan, offline, undefined, error => {
      assert.equal(error.cause?.name, 'AbortError');
      assert.ok(saved && error.message.includes(saved), 'report where the displaced edit can be recovered');
      if (closeFails) assert.match(error.message, /delayed write failure/);
      return true;
    }), displaced => {
      saved = displaced;
      writeFileSync(lock, 'second save', { flag: 'wx' });
    });
  if (closeFails) await failingWriterClose(t, 'package-lock.json', recover);
  else await recover();
  assert.equal(readFileSync(lock, 'utf8'), 'second save');
  assert.equal(readFileSync(join(dir, 'package.json'), 'utf8'), original);
  assert.equal(readFileSync(saved, 'utf8'), 'first save');
});

test('REQ-AGENT-369: cancellation reports cleanup failures after restoring other owned edits', async t => {
  const { dir, original, plan } = await manifestAndLockEdits(t);
  await duringLockRemoval(t, dir, () => { throw Error('cannot remove lock'); },
    () => cancelOnWrite(t, dir, 'package-lock.json', plan, offline, undefined, error => {
      assert.equal(error.cause?.name, 'AbortError');
      assert.match(error.message, /package-lock.json/);
      return true;
    }));
  assert.equal(readFileSync(join(dir, 'package.json'), 'utf8'), original);
  assert.ok(existsSync(join(dir, 'package-lock.json')));
});

async function workersSetup(t, partial) {
  const dir = project(t);
  const versions = { vitest: '5.1.2', wrangler: '4.177.0', '@cloudflare/vitest-plugin': '1.13.2' };
  const manifest = { devDependencies: versions };
  const packages = { '': manifest };
  const plugin = '@cloudflare/vitest-plugin';
  let missing;
  for (const [name, version] of Object.entries(versions)) {
    const fixture = archive(t, name, version, 'module.exports = {};');
    packages[`node_modules/${name}`] = fixture.entry;
    if (partial && name === plugin) missing = fixture;
    else installedPackage(dir, name, version);
  }
  json(dir, 'package.json', manifest);
  json(dir, 'package-lock.json', { lockfileVersion: 3, packages });
  writeFileSync(join(dir, 'wrangler.toml'), 'name = "example"');
  const plan = await planChecks(dir, 'vitest');
  assert.deepEqual(plan.edits, ['vitest.config.mjs']);
  assert.deepEqual(plan.tools, partial ? [`${plugin}@${versions[plugin]}`] : []);
  assert.equal(plan.peakMiB > 0, partial);
  const download = async url => {
    assert.equal(url, missing?.entry.resolved, 'only a missing plugin can be downloaded');
    return missing.bytes;
  };
  return { dir, plan, download, config: join(dir, 'vitest.config.mjs') };
}

for (const operation of ['unlink', 'rmdir']) test(`REQ-AGENT-369: post-commit cleanup warns without discarding prepared tools (${operation})`, async t => {
  const { dir, plan, download, config } = await workersSetup(t, true);
  const warnings = [];
  t.mock.method(console, 'warn', message => warnings.push(message));
  const remove = fs[operation];
  let retained;
  const hook = t.mock.method(fs, operation, async (path, ...args) => {
    if (!path.startsWith(`${dir}/`)) return remove(path, ...args);
    retained = operation === 'unlink' ? dirname(path) : path;
    throw Error('cannot remove staging entry');
  });
  syncBuiltinESMExports();
  let prefix;
  try { prefix = await prepareChecks(plan, undefined, download); }
  finally {
    hook.mock.restore();
    syncBuiltinESMExports();
  }
  assert.ok(prefix);
  t.after(() => rmSync(prefix, { recursive: true, force: true }));
  assert.ok(existsSync(config));
  assert.equal(await findPrepared(dir, 'vitest'), prefix);
  assert.equal((await planChecks(dir, 'vitest')).ready, true);
  assert.ok(existsSync(retained));
  assert.ok(warnings.some(message => /cleanup/i.test(message) && message.includes(relative(dir, retained))), 'identify the remaining staging directory');
});

for (const partial of [false, true]) test(`REQ-AGENT-369: configuration only uses available Workers tools without downloads (partial=${partial})`, async t => {
  const { dir, plan, download, config } = await workersSetup(t, partial);
  await cancelOnWrite(t, dir, 'vitest.config.mjs', plan, download);
  assert.equal(existsSync(config), false);
  assert.equal(await findPrepared(dir, 'vitest'), undefined);
  if (partial) {
    // A second cleanup error must not mask the failed configuration write.
    const remove = fs.rm;
    const hook = t.mock.method(fs, 'rm', async (path, options) => {
      await remove(path, options);
      if (options?.recursive && !path.includes('/partial-')) throw Error('tool cleanup failure');
    });
    try {
      await failingWriterClose(t, 'vitest.config.mjs', () => assert.rejects(prepareChecks(plan, undefined, download), error => {
        assert.match(error.cause?.message, /delayed write failure/);
        assert.match(error.message, /tool cleanup failure/);
        return true;
      }));
    } finally {
      hook.mock.restore();
      syncBuiltinESMExports();
    }
    assert.equal(existsSync(config), false);
    assert.equal(await findPrepared(dir, 'vitest'), undefined);
  }
  const prefix = await prepareChecks(plan, undefined, download);
  if (prefix) t.after(() => rmSync(prefix, { recursive: true, force: true }));
  assert.equal(Boolean(prefix), partial);
  assert.equal((await planChecks(dir, 'vitest')).ready, true);
  assert.ok(existsSync(config));
  rmSync(config);
  const repair = await planChecks(dir, 'vitest');
  assert.deepEqual(repair.tools, []);
  assert.deepEqual(repair.edits, ['vitest.config.mjs']);
  assert.equal(repair.peakMiB, 0);
  await cancelOnWrite(t, dir, 'vitest.config.mjs', repair, offline);
  assert.equal(existsSync(config), false);
  assert.equal(await findPrepared(dir, 'vitest'), prefix);
  await prepareChecks(repair, undefined, offline);
  assert.equal(await findPrepared(dir, 'vitest'), prefix);
  assert.equal((await planChecks(dir, 'vitest')).ready, true);
  assert.ok(existsSync(config));
});

for (const [mode, name] of [['vitest', 'vitest'], ['yaml', 'yaml'], ['prettier', 'prettier']]) {
  test(`REQ-AGENT-369: a conflicting ${mode} installation cannot shadow an approved download`, async t => {
    const dir = project(t);
    const manifest = { devDependencies: { [name]: '5.1.2' } };
    const { entry } = archive(t, name, '5.1.2');
    json(dir, 'package.json', manifest);
    json(dir, 'package-lock.json', { lockfileVersion: 3, packages: { '': manifest, [`node_modules/${name}`]: entry } });
    installedPackage(dir, name, '4.0.0', 'throw Error("never evaluate");');
    await assert.rejects(planChecks(dir, mode), /conflict|incompatible/i);
    assert.equal(await findPrepared(dir, mode), undefined);
  });
}

test('REQ-AGENT-369: check the repository hoist a nested package would run and ignore incidental ancestors', async t => {
  const root = project(t);
  mkdirSync(join(root, '.git'));
  const dir = join(root, 'ui');
  mkdirSync(dir);
  const manifest = { devDependencies: { vitest: '5.1.2' } };
  const { entry } = archive(t, 'vitest', '5.1.2');
  json(dir, 'package.json', manifest);
  json(dir, 'package-lock.json', { lockfileVersion: 3, packages: { '': manifest, 'node_modules/vitest': entry } });
  installedPackage(root, 'vitest', '4.0.0');
  await assert.rejects(planChecks(dir, 'vitest'), /conflict|incompatible/i);
  installedPackage(root, 'vitest', '5.1.2');
  assert.equal((await planChecks(dir, 'vitest')).ready, true);
  mkdirSync(join(dir, '.git'));
  assert.deepEqual((await planChecks(dir, 'vitest')).tools, ['vitest@5.1.2']);
});

test('REQ-AGENT-369: a compatible existing Vitest declaration gets only its missing lock', async t => {
  const dir = project(t);
  const defaults = read(project(t, '.'), 'package-lock.json').packages;
  const pinned = defaults['node_modules/vitest'].version;
  const manifest = { private: true, scripts: { start: 'existing' }, devDependencies: { vitest: `^${pinned}` } };
  json(dir, 'package.json', manifest);
  installReviewedPackages(dir, defaults);
  const before = readFileSync(join(dir, 'package.json'));
  const plan = await planChecks(dir, 'vitest');
  assert.deepEqual(plan.edits, ['package-lock.json']);
  assert.deepEqual(plan.tools, []);
  assert.equal(existsSync(join(dir, 'package-lock.json')), false);
  await prepareChecks(plan, undefined, offline);
  assert.deepEqual(readFileSync(join(dir, 'package.json')), before);
  const lock = read(dir, 'package-lock.json');
  assert.deepEqual(lock.packages[''].devDependencies, manifest.devDependencies);
  assert.equal(lock.packages['node_modules/vitest'].integrity, defaults['node_modules/vitest'].integrity);
  assert.equal((await planChecks(dir, 'vitest')).ready, true);
  for (const devDependencies of [{ vitest: '0.1.0' }, { unrelated: '9.9.9' }, { vitest: 'file:other' }]) {
    const other = project(t);
    json(other, 'package.json', { devDependencies });
    await assert.rejects(planChecks(other, 'vitest'));
    assert.deepEqual(readdirSync(other), ['package.json']);
  }
});

test('REQ-AGENT-369: Wrangler without a manifest offers the project setup, never replaces other package managers', async t => {
  for (const file of ['wrangler.toml', 'wrangler.json', 'wrangler.jsonc']) {
    const dir = project(t);
    writeFileSync(join(dir, file), '');
    const plan = await planChecks(dir, 'vitest');
    assert.deepEqual(plan.edits.sort(), ['package-lock.json', 'package.json', 'vitest.config.mjs']);
    for (const name of ['vitest', 'wrangler', '@cloudflare/vitest-plugin']) assert.ok(plan.tools.some(x => x.startsWith(`${name}@`)));
    assert.deepEqual(readdirSync(dir), [file]);
    writeFileSync(join(dir, 'yarn.lock'), '');
    await assert.rejects(planChecks(dir, 'vitest'), /package manager/i);
  }
});

test('REQ-AGENT-369: a TypeBox-only download covers the pinned package’s block-rounded footprint', async t => {
  const dir = project(t);
  const pin = read(project(t, '.'), 'package-lock.json').packages['node_modules/typebox'];
  const manifest = { devDependencies: { typebox: pin.version } };
  json(dir, 'package.json', manifest);
  json(dir, 'package-lock.json', { lockfileVersion: 3, packages: { '': manifest, 'node_modules/typebox': pin } });
  const plan = await planChecks(dir, 'node-test');
  assert.deepEqual(plan.tools, [`typebox@${pin.version}`]);
  // 1.4.13 has 1,417 entries, charged 11.515625 MiB by extraction.
  assert.ok(plan.peakMiB >= 12, `insufficient approval for TypeBox: ${plan.peakMiB} MiB`);
});

for (const [alias, contents, valid] of [
  ['package/./dist/index.js', 'first', true],
  ['package/./dist/index.js', 'other', false],
  ['package/./../escape', 'first', false],
  ['package/./node_modules/injected', 'first', false],
  ['package/.//absolute', 'first', false],
]) test(`REQ-AGENT-369: archive alias ${alias} with ${contents} content`, async t => {
  const { dir } = lockedFixture(t);
  const src = project(t);
  mkdirSync(join(src, 'package/dist'), { recursive: true });
  json(src, 'package/package.json', { name: 'yaml', version: '2.9.1' });
  writeFileSync(join(src, 'package/dist/index.js'), 'first');
  writeFileSync(join(src, 'alias'), contents);
  const bytes = execFileSync('tar', ['-czf', '-', `--transform=s|^alias$|${alias}|`, 'alias', 'package'], { cwd: src });
  const lock = read(dir, 'package-lock.json');
  lock.packages['node_modules/yaml'].integrity = `sha512-${createHash('sha512').update(bytes).digest('base64')}`;
  json(dir, 'package-lock.json', lock);
  const attempt = prepareChecks(await planChecks(dir, 'node-test'), undefined, async () => bytes);
  if (valid) {
    const prefix = await attempt;
    t.after(() => rmSync(prefix, { recursive: true, force: true }));
    assert.equal(readFileSync(join(prefix, 'node_modules/yaml/dist/index.js'), 'utf8'), 'first');
  } else {
    await assert.rejects(attempt, /archive/i);
    assert.equal(await findPrepared(dir, 'node-test'), undefined);
  }
});

for (const [name, root, valid, extra] of [
  ['@types/chai', 'chai', true], ['@types/chai', 'other', false], ['@types/chai', 'chai', false, 'package'],
  ['@types/node', 'node v25.9', true], ['@types/node', 'node v25.8', false], ['@types/node', 'node v25.9', false, 'node'],
  ['yaml', 'yaml', false], ['yaml', 'yaml v25.9', false],
]) {
  test(`REQ-AGENT-369: verify a single npm archive root for ${name} (${root}, ${extra ?? 'only'})`, async t => {
    const dir = project(t);
    const { bytes, entry } = archive(t, name, '25.9.8', '', root, extra);
    const manifest = { dependencies: { [name]: entry.version } };
    json(dir, 'package.json', manifest);
    json(dir, 'package-lock.json', { lockfileVersion: 3, packages: { '': manifest, [`node_modules/${name}`]: entry } });
    const plan = await planChecks(dir, 'node-test');
    const attempt = prepareChecks(plan, undefined, async () => bytes);
    if (valid) {
      const prefix = await attempt;
      t.after(() => rmSync(prefix, { recursive: true, force: true }));
      assert.deepEqual(read(prefix, `node_modules/${name}/package.json`), { name, version: entry.version });
    } else {
      await assert.rejects(attempt, /archive/i);
      assert.equal(await findPrepared(dir, 'node-test'), undefined);
    }
  });
}
