import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from '../__fixtures__/workflow-yaml.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const { jobs } = parse(readFileSync(join(root, '.github/workflows/bump-shadow-pins.yml'), 'utf8'));
function run(script, cwd, env) {
  const PATH = `${cwd}:${dirname(process.execPath)}:/usr/bin:/bin`;
  return spawnSync('bash', ['-eo', 'pipefail', '-c', script], { cwd, encoding: 'utf8', env: { PATH, ...env } });
}

test('REQ-OPS-020: failed update jobs identify their own candidate without publishing a successful status', () => {
  for (const [id, job] of Object.entries(jobs)) {
    if (id === 'pi-extensions-discover') continue;
    const report = job.steps.find(step => step.if?.includes('failure()'));
    assert.ok(report, id);
    const matrix = job.strategy?.matrix;
    const member = matrix?.include?.[0] ?? (matrix ? Object.fromEntries(Object.keys(matrix).map(key => [key, '@fixture/component'])) : {});
    const field = report.env.COMPONENT?.match(/^\$\{\{ matrix\.(\w+) \}\}$/)?.[1];
    const component = matrix ? member[field] : id;
    assert.ok(component, id);
    const result = run(report.run, root, { GITHUB_JOB: id, COMPONENT: member[field] ?? '', VERSION: '2.1.0' });
    assert.equal(result.status, 1, id);
    assert.match(result.stdout, /^::error /, id);
    assert.ok(result.stdout.includes(`${component}@2.1.0`), id);
  }
});

for (const name of ['context-mode', 'chrome-devtools-mcp']) {
  test(`REQ-OPS-020: ${name} rejects an incompatible locked candidate before push`, t => {
    const cwd = mkdtempSync(join(tmpdir(), 'shadow-patch-'));
    t.after(() => rmSync(cwd, { recursive: true, force: true }));
    mkdirSync(join(cwd, 'scripts'));
    const script = name === 'context-mode' ? 'patch-context-mode-bundles.mjs' : 'patch-chrome-devtools-timeouts.mjs';
    copyFileSync(join(root, 'scripts', script), join(cwd, 'scripts', script));
    const write = (path, text) => writeFileSync(join(cwd, path), text);
    const latest = '9.9.9';
    // Substitute only the registry install. Run the actual image patchers on disposable package files.
    writeFileSync(join(cwd, 'npm'), '#!/bin/sh\n[ "$1" = ci ] && [ -z "$GH_TOKEN" ]\n', { mode: 0o755 });
    for (const tree of ['preseed/npm-tools', 'preseed/agents/pi']) {
      const target = `${tree}/node_modules/${name}`;
      mkdirSync(join(cwd, target, 'pi'), { recursive: true });
      write(`${target}/package.json`, JSON.stringify({ name, version: latest }));
      if (name === 'context-mode') for (const file of ['cli.mjs', 'server.mjs', 'hook.mjs', 'pi/index.js', 'run.mjs', 'search.mjs']) {
        if (tree.endsWith('/pi') && file === 'server.mjs') continue;
        write(`${target}/${file}`, 'export {};');
      }
    }
    const steps = jobs[name].steps;
    const gate = steps.find(step => step.name === 'Check image patch compatibility');
    assert.ok(gate);
    assert.ok(steps.indexOf(gate) < steps.findIndex(step => step.run?.includes('git push ')));
    // A Chrome no-op still needs to reject incompatible bytes in the image lock.
    if (name === 'chrome-devtools-mcp') assert.equal(gate.if, undefined);
    const check = () => run(gate.run, cwd, { LAT: latest });
    const failed = check();
    assert.notEqual(failed.status, 0);
    assert.match(failed.stderr, name === 'context-mode' ? /server.mjs not found/ : /Unreviewed Chrome SDK version/);
    if (name === 'context-mode') {
      write('preseed/agents/pi/node_modules/context-mode/server.mjs', 'export {};');
      const passed = check();
      assert.equal(passed.status, 0, passed.stderr);
    }
  });
}

test('REQ-OPS-020 AC6: Pi preparation and preview failures block the candidate before branch reuse', t => {
  const steps = jobs['agent-clis'].steps;
  const gate = steps.find(step => step.name === 'Qualify Pi session previews');
  assert.ok(gate, 'missing Pi runtime candidate qualification');
  assert.ok(steps.indexOf(gate) < steps.findIndex(step => step.id === 'branch'));
  const cwd = mkdtempSync(join(tmpdir(), 'shadow-pi-runtime-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, 'scripts'));
  copyFileSync(join(root, 'Dockerfile'), join(cwd, 'Dockerfile'));
  // Use the real preparation admission on an unsupported version. A separate
  // fixture models admitted bytes whose offline behavior no longer qualifies.
  for (const name of ['patch-pi-tool-priority.mjs', 'patch-pi-native-model-display.mjs', 'pi-session-preview.mjs']) {
    copyFileSync(join(root, 'scripts', name), join(cwd, 'scripts', name));
  }
  writeFileSync(join(cwd, 'scripts/update-pi-runtime-artifacts.mjs'), `
    import { writeFileSync } from 'node:fs';
    import { patchPiToolPriority } from './patch-pi-tool-priority.mjs';
    if (process.argv[3] === '999.0.0') {
      writeFileSync('package.json', JSON.stringify({name:'@earendil-works/pi-coding-agent', version:process.argv[3]}));
      patchPiToolPriority('.');
    }
  `);
  writeFileSync(join(cwd, 'docker'), `#!/bin/sh
    printf '::error::untrusted candidate output'
    exit "$RESULT"
  `, { mode: 0o755 });
  const check = (LAT, RESULT) => run(gate.run, cwd, { GITHUB_WORKSPACE: cwd, CUR: '1.12.0', LAT, RESULT });
  const unsupported = check('999.0.0', '0');
  assert.notEqual(unsupported.status, 0);
  assert.match(unsupported.stderr + unsupported.stdout, /reviewed Pi version/);
  assert.match(unsupported.stdout, /::error .*999\.0\.0.*pi-session-preview\.mjs/);
  const broken = check('999.0.1', '1');
  assert.notEqual(broken.status, 0);
  const marker = broken.stdout.match(/::stop-commands::([^\n]+)/)?.[1];
  assert.ok(marker);
  const [muted, restored] = broken.stdout.split(`\n::${marker}::\n`);
  assert.match(muted, /untrusted candidate output/);
  assert.match(restored, /::error .*999\.0\.1.*session-preview\.test\.mjs/);
  const accepted = check('999.0.1', '0');
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.doesNotMatch(accepted.stdout, /::error title=/);
});

test('REQ-OPS-020: an unreviewed rclone bump must not qualify against the previous source', () => {
  const steps = jobs['image-ci-pins'].steps;
  const gate = steps.find(step => step.name === 'Check rclone patch compatibility');
  assert.ok(gate);
  assert.ok(steps.indexOf(gate) < steps.findIndex(step => step.run?.includes('git push ')));
  const result = run(gate.run, root, { LAT: '1.999.0' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /rclone 1\.999\.0/);
});

test('REQ-OPS-020: Pi loader diagnostics fail extension bumps even when Pi exits zero', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'shadow-load-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const deps = join(cwd, 'preseed/agents/pi/node_modules');
  mkdirSync(join(deps, '.bin'), { recursive: true });
  symlinkSync(join(root, 'scripts'), join(cwd, 'scripts'), 'dir');
  writeFileSync(join(cwd, 'npm'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  writeFileSync(join(deps, '.bin/pi'), '#!/bin/sh\necho "Error: Failed to load extension $3" >&2\nexit 0\n', { mode: 0o755 });
  for (const [pkg, entry] of Object.entries({
    'pi-web-access': 'dist/index.js', 'pi-evaluate': 'extensions/evaluate.ts',
    'pi-open-tui': 'extensions/open-tui/index.ts', '@calesennett/pi-codex-fast': 'extensions/codex-fast.ts',
  })) {
    const path = join(deps, pkg, entry);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, 'export default function () {}');
    const result = run('bash scripts/ci/qualify-pi-extension.sh', cwd, { PKG: pkg, LAT: '2.1.0' });
    assert.notEqual(result.status, 0, pkg);
    assert.match(result.stderr, /Pi JITI extension loading failed/);
    assert.ok(result.stderr.includes(`${pkg}/${entry}`));
  }
});
