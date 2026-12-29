import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { getPriority, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { readPiWebDependencies, startPiWebPreload } from '../src/pi-web-preload.ts';

const web = 'pi-web/node_modules/@jmfederico/pi-web/dist';
const sdk = 'npm-tools/node_modules/@earendil-works/pi-coding-agent/dist';
function fixture(t, base = tmpdir()) {
  const root = mkdtempSync(join(base, 'pi-web-preload-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (name, data) => {
    const file = join(root, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, data);
    return file;
  };
  return { root, put };
}

test('reads only bounded image dependencies without evaluating code or following links', t => {
  const { root, put } = fixture(t);
  const marker = join(root, 'executed');
  const trap = `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'executed');`;
  for (const path of [`${web}/server/sessiond.js`, `${web}/server/index.js`, `${sdk}/bundle/index.js`,
    `${sdk}/bundle/chunks/runtime.js`, 'pi-web/node_modules/fastify/lib/request.js']) put(path, trap);
  const profile = put('home/.pi/agent/settings.js', 'private');
  symlinkSync(profile, join(root, sdk, 'bundle/chunks/link.js'));
  symlinkSync(dirname(profile), join(root, web, 'server/sessions'));
  symlinkSync(dirname(profile), join(root, web, 'shared'));
  put(`${web}/server/plugins/entry.js`, trap);
  put(`${sdk}/extensions/entry.js`, trap);
  put(`${sdk}/index.js`, trap);
  put(`${sdk}/core/agent-session.js`, 'unused');
  put(`${web}/server/index.js.map`, trap);
  put(`${web}/pi-packages/workflows/index.js`, trap);
  assert.deepEqual(readPiWebDependencies(root), { files: 5, bytes: trap.length * 5 });
  assert.equal(existsSync(marker), false);
  put(`${sdk}/bundle/chunks/large.js`, Buffer.alloc(5 * 2 ** 20));
  assert.equal(readPiWebDependencies(root).files, 5);
});

test('Code reads only native CLI bundles during restore, including large chunks', async t => {
  const { root, put } = fixture(t);
  const bundle = `${sdk}/bundle`;
  const marker = join(root, 'executed');
  const trap = `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'executed');`;
  put(`${bundle}/cli.js`, trap);
  put(`${bundle}/cli-runtime.js`, trap);
  put(`${bundle}/chunks/main.js`, Buffer.alloc(3 * 1024 * 1024));
  put(`${bundle}/chunks/main.js.map`, 'map');
  put(`${web}/server/index.js`, 'web');
  const profile = put('home/.pi/agent/settings.js', 'private');
  symlinkSync(profile, join(root, bundle, 'chunks/link.js'));
  const helper = new URL('../src/pi-web-preload.ts', import.meta.url);
  const result = join(root, 'totals.json');
  const probe = put('reader.mjs', `import { writeFileSync } from 'node:fs';
    import { readPiWebDependencies } from ${JSON.stringify(helper.href)};
    const totals = readPiWebDependencies(${JSON.stringify(root)}, process.argv[2]);
    writeFileSync(${JSON.stringify(result)}, JSON.stringify(totals));`);
  const child = startPiWebPreload('terminal', join(root, 'restored'), probe);
  assert.deepEqual(await once(child, 'close'), [0, null]);
  assert.deepEqual(JSON.parse(readFileSync(result, 'utf8')), { files: 3, bytes: 3 * 1024 * 1024 + trap.length * 2 });
  // Chat needs the shared chunks, but never the CLI or RPC launchers.
  put(`${bundle}/index.js`, trap);
  put(`${bundle}/rpc-entry.js`, trap);
  assert.deepEqual(readPiWebDependencies(root, 'chat'), { files: 3, bytes: 3 + 3 * 1024 * 1024 + trap.length });
  assert.equal(existsSync(marker), false);
});

test('runs one disposable idle reader without inherited Node hooks or profile environment', async t => {
  const { root, put } = fixture(t);
  const hook = put('trap.cjs', 'process.exit(51)');
  const probe = put('probe.mjs', `import { getPriority } from 'node:os';
    if (getPriority(0) !== 19 || process.cwd() !== '/' || process.env.HOME || process.env.PI_CODING_AGENT_DIR) process.exit(52);`);
  const prior = process.env.NODE_OPTIONS;
  process.env.NODE_OPTIONS = `--require=${hook}`;
  try {
    const priority = getPriority(0);
    const start = script => startPiWebPreload('chat', join(root, 'restored'), script);
    const reader = start(probe);
    assert.deepEqual(await once(reader, 'close'), [0, null]);
    assert.equal(getPriority(0), priority);
    const pending = start(put('pending.mjs', 'setInterval(() => {}, 1000)'));
    const closed = once(pending, 'close');
    pending.kill();
    assert.equal((await closed)[1], 'SIGTERM');
    assert.notEqual((await once(start(join(root, 'missing')), 'close'))[0], 0);
  } finally {
    if (prior === undefined) delete process.env.NODE_OPTIONS;
    else process.env.NODE_OPTIONS = prior;
  }
});

test('moves cold file reads off the launch path on a disposable cache fixture', async t => {
  // TMPDIR can be tmpfs. Use local disk so direct writes create genuinely cold files.
  const { root, put } = fixture(t, '/tmp');
  const helper = new URL('../src/pi-web-preload.ts', import.meta.url);
  const script = put('reader.mjs', `import { readPiWebDependencies } from ${JSON.stringify(helper.href)};
    readPiWebDependencies(${JSON.stringify(root)});`);
  const files = Array.from({ length: 16 }, (_, i) => put(`${sdk}/bundle/chunks/${i}.js`, ''));
  // Direct writes only to fresh disposable files; never evict shared cache pages.
  const fill = () => files.every(file => spawnSync('/usr/bin/dd', ['if=/dev/zero', `of=${file}`, 'oflag=direct',
    'bs=256K', 'count=1', 'status=none']).status === 0);
  const sample = () => {
    const before = process.resourceUsage().fsRead;
    const start = performance.now();
    for (const file of files) readFileSync(file);
    return { ms: performance.now() - start, blocks: process.resourceUsage().fsRead - before };
  };
  if (!fill()) return t.skip('direct fixture writes unavailable');
  const resident = () => {
    const out = spawnSync('/usr/bin/fincore', ['-bn', '-o', 'RES', ...files], { encoding: 'utf8' });
    if (out.status !== 0) return null;
    return out.stdout.trim().split(/\s+/).reduce((sum, n) => sum + Number(n), 0);
  };
  const initial = resident();
  const cold = sample();
  if (!fill()) return t.skip('unable to reset disposable pages');
  const before = resident();
  const start = performance.now();
  assert.deepEqual(await once(startPiWebPreload('chat', join(root, 'restored'), script), 'close'), [0, null]);
  const preloadMs = performance.now() - start;
  const after = resident();
  const warm = sample();
  t.diagnostic(JSON.stringify({ initial, cold, before, preloadMs, after, warm }));
  if (before === null || before > 0 || initial !== 0) return t.skip('cannot establish cold fixture');
  assert.equal(after, 4 * 1024 * 1024);
  if (cold.blocks) assert.ok(warm.blocks < cold.blocks);
});

test('restricts read-ahead to eligible Classic Pi during pending restore', t => {
  const { root, put } = fixture(t);
  const flag = join(root, 'restored');
  assert.equal(startPiWebPreload(undefined, flag), undefined);
  assert.equal(startPiWebPreload('chat', undefined), undefined);
  put('restored', '');
  assert.equal(startPiWebPreload('chat', flag), undefined);
  assert.equal(startPiWebPreload('terminal', flag), undefined);
});

if (existsSync(`/opt/codeflare/${web}/server/sessiond.js`)) {
  test('reads the installed image within the serial read-ahead budget', async t => {
    const { root } = fixture(t);
    const start = performance.now();
    assert.deepEqual(await once(startPiWebPreload('chat', join(root, 'restored')), 'close'), [0, null]);
    const elapsedMs = performance.now() - start;
    const { files, bytes } = readPiWebDependencies('/opt/codeflare');
    t.diagnostic(JSON.stringify({ elapsedMs, files, bytes }));
    assert.ok(files > 0 && files <= 768 && bytes > 0 && bytes <= 16 * 1024 * 1024);
  });
}
