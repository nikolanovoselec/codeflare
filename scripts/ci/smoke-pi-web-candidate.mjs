// Offline REQ-OPS-020 check: exercise the shadow-pin preparer on the locked client.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const image = new URL('../../image/pi-web/', import.meta.url);
const packagePath = 'node_modules/@jmfederico/pi-web';
const stock = new URL(`${packagePath}/`, image);
const manifest = JSON.parse(readFileSync(new URL('package.json', stock), 'utf8'));
const [major, minor, patch] = manifest.version.split('.');
const candidate = `${major}.${minor}.${BigInt(patch) + 1n}`;
const assets = 'dist/client/assets';
const assetNames = readdirSync(new URL(`${assets}/`, stock));
const [main] = assetNames.filter(name => /^main-[\w-]+\.js$/.test(name));
const [entry] = assetNames.filter(name => /^index-[\w-]+\.js$/.test(name));
const startupChunks = assetNames.filter(name => /^(?:main|styles|vendor-editor-core|vendor-editor-languages)-[\w-]+\.js$/.test(name)).sort();
assert.equal(startupChunks.length, 4);
function verifyStartupModulePreloads(html) {
  const entryPosition = html.indexOf(`<script type="module" crossorigin src="./assets/${entry}"></script>`);
  assert.ok(entryPosition >= 0);
  const preloads = [...html.matchAll(/<link rel="modulepreload" crossorigin href="([^"]+)">/g)];
  assert.deepEqual(preloads.map(match => match[1]).sort(), startupChunks.map(name => `./assets/${name}`));
  assert.ok(preloads.every(match => match.index < entryPosition), 'the document can fetch its static startup chunks before executing the entrypoint');
}

const pristine = readFileSync(new URL(`${assets}/${main}`, stock), 'utf8');
// Include stock bindings referenced from injected code, not just replacement sites.
const drifted = [
  pristine.replace('return`${e.provider}/${e.id}`}', 'return e.id}'),
  pristine.replace('r=n===``?t:`${n}/${t}`;', 'r=n===``?t:`${n}/${e.model.id}`;'),
  pristine.replace('if(I7(t)){let e=L7(u);', 'if(I7(t)){let e=otherToolName(u);'),
  pristine.replace('={workspaceResolution:', '={resolveWorkspace:'),
  pristine.replace('function Kf(e){let t=[];for(let n of e){let e=Zf(n);', 'function changedTranscriptProjection(e){let t=[];for(let n of e){let e=Zf(n);'),
  pristine.replace('this.host=e,this.getPopup=t,', 'this.host=e,this.getPanel=t,'),
];
for (const source of drifted) assert.ok(source !== pristine, 'the fixture must introduce actual source drift');
// REQ-OPS-054: both packages request older glob majors. Exercise the installed
// consumers in the services lane, where both locked trees are available.
async function verifyGlobConsumers(root) {
  mkdirSync(root);
  writeFileSync(join(root, 'public.txt'), 'visible');
  writeFileSync(join(root, 'ignored.txt'), 'excluded');
  const ignore = ['ignored.txt'];
  const archive = createRequire(import.meta.url)('archiver-utils');
  assert.deepEqual(archive.file.expand({ cwd: root, ignore }, '*.txt'), ['public.txt']);

  const web = createRequire(new URL('package.json', image));
  const app = web('fastify')();
  try {
    await app.register(web('@fastify/static'), { root, wildcard: false, globIgnore: ignore });
    const response = await app.inject('/public.txt');
    assert.equal(response.statusCode, 200);
    assert.equal(response.body, 'visible');
    assert.equal((await app.inject('/ignored.txt')).statusCode, 404);
  } finally {
    await app.close();
  }
  console.log('Verified archive selection and Pi Web static route exclusions');
}

const fixture = mkdtempSync(join(tmpdir(), 'pi-web-candidate-'));
try {
  await verifyGlobConsumers(join(fixture, 'glob'));
  const sheet = 'codeflare-chrome/browser/footer.css';
  mkdirSync(dirname(join(fixture, sheet)), { recursive: true });
  copyFileSync(new URL(sheet, image), join(fixture, sheet));
  const installed = join(fixture, packagePath);
  mkdirSync(join(installed, assets), { recursive: true });
  writeFileSync(join(installed, 'package.json'), JSON.stringify({ ...manifest, version: candidate }));
  const bundle = join(installed, assets, main);
  for (const file of ['dist/piRuntime.js', 'dist/client/index.html', 'dist/server/sessions/sessionRoutes.js', 'dist/server/sessiond/sessionProxyRoutes.js',
    'dist/pi-packages/session-naming/extensions/index.js',
    'dist/pi-packages/private-input/browser/pi-web-plugin.js', 'dist/server/sessions/transcriptMessages.js', 'dist/server/sessions/pendingExtensionDialogStore.js',
    'dist/server/sessions/piSessionService.js', 'dist/pi-web-plugins/files/browser/pi-web-plugin.js',
    ...[entry, ...startupChunks.filter(name => name !== main)].map(name => `${assets}/${name}`)]) {
    mkdirSync(dirname(join(installed, file)), { recursive: true });
    copyFileSync(new URL(file, stock), join(installed, file));
  }
  for (const source of [...drifted, pristine]) {
    copyFileSync(new URL('prepare-client.mjs', image), join(fixture, 'prepare-client.mjs'));
    writeFileSync(bundle, source);
    const result = spawnSync(process.execPath, [fileURLToPath(new URL('./prepare-pi-web-candidate.mjs', import.meta.url)),
      manifest.version, candidate, '--prepare-only'], { cwd: fixture, encoding: 'utf8' });
    if (result.error) throw result.error;
    if (source === pristine) {
      assert.equal(result.status, 0, result.stderr);
      assert.notEqual(readFileSync(bundle, 'utf8'), source, 'the compatible client was actually patched');
      const html = readFileSync(join(installed, 'dist/client/index.html'), 'utf8');
      verifyStartupModulePreloads(html);
    } else {
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, /Pinned Pi Web client source drift/);
      assert.equal(readFileSync(bundle, 'utf8'), source, 'reject drift without partially patching the client');
      assert.deepEqual(readFileSync(join(installed, 'dist/client/index.html')), readFileSync(new URL('dist/client/index.html', stock)));
    }
  }
  console.log('Pi Web candidate preflight accepted compatible source and refused patch drift');
} finally {
  rmSync(fixture, { recursive: true, force: true });
}
