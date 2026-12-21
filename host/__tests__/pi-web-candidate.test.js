import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

const read = path => readFileSync(new URL('../../' + path, import.meta.url), 'utf8');

// Run the actual qualification CLI in an isolated checkout. Only the package,
// preparer workload and browser workload are small offline stand-ins.
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'shadow-web-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const image = join(dir, 'image/pi-web'), scripts = join(dir, 'scripts/ci');
  const stock = join(image, 'node_modules/@jmfederico/pi-web');
  mkdirSync(join(stock, 'dist/client'), { recursive: true });
  const plugin = join(image, 'codeflare-chrome/browser');
  mkdirSync(plugin, { recursive: true });
  writeFileSync(join(plugin, 'index.js'), 'checkout plugin');
  mkdirSync(scripts, { recursive: true });
  for (const file of ['prepare-pi-web-candidate.mjs', 'semver-forward.mjs', 'smoke-pi-web-startup.mjs']) {
    copyFileSync(new URL('../../scripts/ci/' + file, import.meta.url), join(scripts, file));
  }
  const preparer = join(image, 'prepare-client.mjs');
  const original = `import { readFileSync, writeFileSync } from 'node:fs';
    const path = new URL('./node_modules/@jmfederico/pi-web/', import.meta.url);
    const manifest = JSON.parse(readFileSync(new URL('package.json', path)));
    if (manifest.version !== '1.0.0') throw Error('version mismatch');
    const file = new URL('dist/client/index.html', path);
    const client = readFileSync(file, 'utf8');
    if (!client.includes('stock')) throw Error('Pinned Pi Web client source drift');
    writeFileSync(file, client.replace('stock', 'prepared'));`;
  writeFileSync(preparer, original);
  writeFileSync(join(stock, 'package.json'), JSON.stringify({ name: '@jmfederico/pi-web', version: '1.1.0' }));
  const browser = join(dir, 'google-chrome');
  writeFileSync(browser, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  // Share the actual client, plugin and qualification channel with the mounted runner.
  writeFileSync(join(scripts, 'smoke-pi-web-system-rows.mjs'), `
    import { readFile } from 'node:fs/promises';
    import { accessSync, constants, writeSync } from 'node:fs';
    import { client, chromePlugin, reportQualification } from './smoke-pi-web-startup.mjs';
    const appHtml = await readFile(new URL('index.html', client), 'utf8');
    if (process.argv[2] !== '--qualify') throw Error('missing candidate mode');
    accessSync(process.env.CI_CHROMIUM_EXECUTABLE, constants.X_OK);
    if (!appHtml.startsWith('prepared')) throw Error('not the prepared candidate');
    if ((await readFile(new URL('index.js', chromePlugin), 'utf8')) !== 'checkout plugin') throw Error('wrong plugin');
    if (appHtml.includes('jump')) throw Error('hands-off history moved 23px');
    if (appHtml.includes('skipped')) process.exit(0);
    const completed = ['reader-390', 'reader-800', 'interrupted', 'hidden-390', 'mixed-390', 'hidden-480', 'mixed-480',
      'questionnaire-entrance', 'questionnaire-handoff', 'questionnaire-dismissal', 'tasks-1198', 'tasks-390'];
    if (appHtml.includes('partial')) completed.pop();
    if (appHtml.includes('stale')) { writeSync(3, JSON.stringify({ version: '1.0.0', checks: completed })); process.exit(0); }
    await reportQualification(completed);
    if (appHtml.includes('late')) process.exitCode = 4;`);
  const run = (input, version = '1.1.0', installed = true, args = ['--qualify']) => {
    const client = join(stock, 'dist/client/index.html');
    writeFileSync(client, input);
    const result = spawnSync(process.execPath, [join(scripts, 'prepare-pi-web-candidate.mjs'), '1.0.0', version, ...args], {
      cwd: image, encoding: 'utf8', env: { CI_CHROMIUM_EXECUTABLE: installed ? browser : join(dir, 'missing-browser') },
    });
    assert.equal(result.error, undefined);
    const unchanged = existsSync(preparer) && readFileSync(preparer, 'utf8') === original;
    return { status: result.status, log: result.stdout + result.stderr, client: readFileSync(client, 'utf8'), unchanged };
  };
  run.workflow = (script, input, version) => {
    // Substitute package provisioning, not the actual workflow decision or CLI.
    mkdirSync(join(dir, 'preseed/agents/pi'), { recursive: true });
    writeFileSync(join(dir, 'npm'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    writeFileSync(join(dir, 'scripts/regenerate-npm-package-lock.mjs'), '');
    writeFileSync(join(image, 'package.json'), JSON.stringify({ dependencies: { '@jmfederico/pi-web': '1.0.0' } }));
    writeFileSync(join(stock, 'dist/client/index.html'), input);
    const result = spawnSync('bash', ['-ec', script], { cwd: dir, encoding: 'utf8',
      env: { COOLDOWN_VERSION: version, PATH: `${dir}:${dirname(process.execPath)}:/usr/bin:/bin` } });
    assert.equal(result.error, undefined);
    return { status: result.status, log: result.stdout + result.stderr };
  };
  return run;
}

test('REQ-OPS-020: only a forward, prepared Pi Web candidate with completed browser checks qualifies', t => {
  const run = fixture(t);
  const ok = run('stock');
  assert.equal(ok.status, 0, ok.log);
  assert.match(ok.log, /mounted qualification passed: 1\.1\.0/);
  assert.equal(ok.client, 'prepared');
  assert.ok(ok.unchanged, 'production guard unchanged');
  const skip = run('stock', '1.0.0');
  assert.notEqual(skip.status, 0, 'workflow handles no candidate before invoking qualification');
  assert.doesNotMatch(skip.log, /qualification passed/);
  assert.equal(skip.client, 'stock');
  const omitted = run('stock', '1.1.0', false, []);
  assert.notEqual(omitted.status, 0, 'losing the qualification switch cannot silently bypass the browser');
  assert.equal(omitted.client, 'stock');
  const offline = run('stock', '1.1.0', false, ['--prepare-only']);
  assert.equal(offline.status, 0, offline.log);
  assert.equal(offline.client, 'prepared');
  assert.doesNotMatch(offline.log, /qualification passed/);
});

for (const [input, expected] of [['drift', /source drift/], ['stock jump', /hands-off history/],
  ['stock skipped', /incomplete|no completed/i], ['stock missing', /browser/i],
  ['stock partial', /incomplete.*tasks-390/i], ['stock stale', /version/i], ['stock late', /browser/i]]) {
  test(`REQ-OPS-020: reject Pi Web candidate on ${input}`, t => {
    const result = fixture(t)(input, '1.1.0', input !== 'stock missing');
    assert.notEqual(result.status, 0);
    assert.match(result.log, /1\.1\.0/);
    assert.match(result.log, expected);
    assert.doesNotMatch(result.log, /qualification passed/);
    if (input === 'drift') assert.equal(result.client, input);
    assert.ok(result.unchanged, 'production guard unchanged');
  });
}

test('REQ-OPS-020: read-only Shadow Pins runs mounted qualification only for newer eligible Pi Web', t => {
  const require = createRequire(import.meta.url);
  const { parse } = require(require.resolve.paths('yaml').some(dir => existsSync(join(dir, 'yaml/package.json')))
    ? 'yaml' : '/opt/codeflare/oxlint/node_modules/yaml');
  const workflow = parse(readFileSync(new URL('../../.github/workflows/bump-shadow-pins.yml', import.meta.url), 'utf8'));
  const job = workflow.jobs['pi-web'];
  assert.deepEqual(job.permissions ?? workflow.permissions, { contents: 'read' });
  assert.equal(job.steps.find(step => step.uses?.startsWith('actions/checkout@')).with['persist-credentials'], false);
  const step = job.steps.find(step => step.env?.COOLDOWN_VERSION);
  const { workflow: run } = fixture(t);
  for (const version of ['', '1.0.0']) {
    const result = run(step.run, 'stock jump', version);
    assert.equal(result.status, 0, result.log);
    assert.match(result.log, /No .*release/);
    assert.doesNotMatch(result.log, /qualification passed/);
  }
  const failed = run(step.run, 'stock jump', '1.1.0');
  assert.notEqual(failed.status, 0, failed.log);
  assert.match(failed.log, /hands-off history/);
  const passed = run(step.run, 'stock', '1.1.0');
  assert.equal(passed.status, 0, passed.log);
  assert.match(passed.log, /mounted qualification passed: 1\.1\.0/);
  t.diagnostic(`Offline: both skips, reader jump refused; ${passed.log.trim().split('\n').at(-1)}`);
  // Include the provisioning and browser handoff in the offline test report:
  // these boundaries are inspected here, not claimed as live browser results.
  const runner = read('scripts/ci/smoke-pi-web-system-rows.mjs');
  const trace = (label, text, matches) => t.diagnostic(label + ': ' + text.split('\n')
    .filter(line => matches.test(line)).map(line => line.trim()).join(' '));
  t.diagnostic(`Read-only job on ${job['runs-on']}: ` + job.steps.map(s => s.name ?? s.uses).join(' → '));
  trace('Shadow Pins', step.run, /set -|semver-forward|CI_CHROMIUM|npm |cd image|regenerate-|prepare-pi-web/);
  trace('Inputs', read('scripts/ci/smoke-pi-web-startup.mjs'), /^export const |const . version |writeSync\(3/);
  trace('Renderer', runner, /^const (qualifying|appHtml|chromeBundle) =|end\(chromeBundle|await import\('\/assets|index.js'\);$/);
  trace('Mounted', runner, /await exercise\(|initial = offset\(\); \/\/|before = offset\(\)|i <= 13;|drift = offset|Keyboard reopen lost|show Events'\)|Earlier history dropped/);
  trace('Completion', runner, /checks.push\(name|completed.push|Live Todo edits,|browser = spawn|await runPhase\('stock|verifyStockTranscriptControls\(browser|reportQualification\(completed/);
  trace('PR', read('.github/actions/prepare-pi-web/prepare.sh'), /cd image|smoke-pi-web-candidate|node prepare-client/);
  trace('PR Chromium', read('.github/workflows/test.yml'), /node scripts\/ci\/smoke-pi-web-system-rows/);
  trace('Production', read('Dockerfile'), /node prepare-client/);
});
