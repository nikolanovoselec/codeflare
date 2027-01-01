import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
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

test('REQ-AGENT-192: detects Workers and Solid test packages without loading project code or requesting unrelated tools', async t => {
  for (const [name, required, excluded] of [
    ['.', ['vitest', 'wrangler', '@cloudflare/vitest-plugin'], ['jsdom', 'knip', 'oxlint']],
    ['web-ui', ['vitest', '@solidjs/vite-plugin', 'jsdom', 'vitest-jest-dom'], ['wrangler', 'knip', 'oxlint']],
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

test('REQ-AGENT-192: proposes missing repository declarations and locks without changing tracked files before consent', async t => {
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

test('REQ-AGENT-192: standalone checks need no repository writes and reject unspecified tools', async t => {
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

test('REQ-AGENT-192: prepared tools are project-bound, script-free, reusable and confined to disk-backed /tmp', async t => {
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

test('REQ-AGENT-192: Node test imports use approved packages, prefer local exports and reject outside links', async t => {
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

test('REQ-AGENT-192: stale or cancelled approval and corrupt archives never publish a tool', async t => {
  const { dir } = lockedFixture(t);
  const plan = await planChecks(dir, 'yaml');
  await assert.rejects(prepareChecks(plan, AbortSignal.abort(), async () => { throw Error('unexpected download'); }), /abort/i);
  await assert.rejects(prepareChecks(plan, undefined, async () => Buffer.from('tampered')), /integrity|digest/i);
  assert.equal(await findPrepared(dir, 'yaml'), undefined);
  json(dir, 'package.json', { ...read(dir, 'package.json'), name: 'changed' });
  await assert.rejects(prepareChecks(plan, undefined, async () => { throw Error('unexpected download'); }), /changed|stale/i);
  assert.equal(await findPrepared(dir, 'yaml'), undefined);
});

test('REQ-AGENT-192: rejects unsafe sources, lock escapes, symlinked project inputs and incompatible pins before provisioning', async t => {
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

test('REQ-AGENT-192: a matching project installation is reused and does not request space', async t => {
  const { dir } = lockedFixture(t);
  mkdirSync(join(dir, 'node_modules/yaml'), { recursive: true });
  json(dir, 'node_modules/yaml/package.json', { name: 'yaml', version: '2.9.1' });
  writeFileSync(join(dir, 'node_modules/yaml/index.js'), 'throw Error("never load installed code during the offer")');
  const plan = await planChecks(dir, 'yaml');
  assert.equal(plan.ready, true);
  assert.equal(plan.peakMiB, 0);
  assert.deepEqual(plan.edits, []);
});

test('REQ-AGENT-192: missing Workers and Solid test configuration is disclosed; ordinary Node needs no tools', async t => {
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

test('REQ-AGENT-192: a changed lock during extraction cannot publish stale tools', async t => {
  const { dir, bytes } = lockedFixture(t);
  const plan = await planChecks(dir, 'yaml');
  await assert.rejects(prepareChecks(plan, undefined, async () => {
    const lock = read(dir, 'package-lock.json');
    json(dir, 'package-lock.json', { ...lock, name: 'changed' });
    return bytes;
  }), /changed|stale/i);
  assert.equal(await findPrepared(dir, 'yaml'), undefined);
});

test('REQ-AGENT-192: refuses links in a correctly pinned archive and leaves existing files untouched', async t => {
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

test('REQ-AGENT-192: rejects mismatched declarations and never treats package manager overrides as downloads', async t => {
  const { dir } = lockedFixture(t);
  for (const spec of ['^1.0.0', 'git+https://example.com/a.git', 'https://example.com/archive.tgz', 'file:../project']) {
    json(dir, 'package.json', { devDependencies: { yaml: spec } });
    await assert.rejects(planChecks(dir, 'yaml'));
  }
});

test('REQ-AGENT-192: rejects substituted identities and does not add npm setup to another package manager', async t => {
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

test('REQ-AGENT-192: rejects partial manifest input instead of replacing existing metadata', async t => {
  const dir = project(t);
  for (const invalid of [[], null, 'package', { devDependencies: [] }, { optionalDependencies: { keep: '1.0.0' } }]) {
    json(dir, 'package.json', invalid);
    await assert.rejects(planChecks(dir, 'vitest'));
    assert.deepEqual(read(dir, 'package.json'), invalid);
  }
});

test('REQ-AGENT-192: an existing compatible parser is used even without a lock, but no unpinned download is offered', async t => {
  const dir = project(t);
  json(dir, 'package.json', { devDependencies: { yaml: '^2.9.0' } });
  await assert.rejects(planChecks(dir, 'yaml'));
  mkdirSync(join(dir, 'node_modules/yaml'), { recursive: true });
  json(dir, 'node_modules/yaml/package.json', { name: 'yaml', version: '2.9.1' });
  writeFileSync(join(dir, 'node_modules/yaml/index.js'), 'module.exports = {};');
  assert.equal((await planChecks(dir, 'yaml')).ready, true);
});
