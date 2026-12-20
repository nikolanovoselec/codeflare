import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

for (const name of ['pi-mcp-adapter', 'pi-open-tui', 'pi-smart-compact', 'pi-smart-session', 'pi-smart-memory', 'pi-hermes-memory']) {
test(`REQ-OPS-054 AC6: the real Pi updater preserves aligned pins and startup filters (${name})`, () => {
  const updater = fileURLToPath(new URL('../../scripts/ci/apply-pi-extension-pin.mjs', import.meta.url));
  const root = mkdtempSync(join(tmpdir(), 'pi-shadow-pin-'));
  const current = '5.3.1';
  const latest = '5.3.2'; // Fixture-only version strings; no installation or publication.
  try {
    for (const path of ['preseed/agents/pi/package.json', 'preseed/npm-tools/package.json']) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), JSON.stringify({ dependencies: { [name]: current, unrelated: current },
        overrides: { [name]: current, unrelated: current } }));
    }
    mkdirSync(join(root, 'host/__tests__'), { recursive: true });
    writeFileSync(join(root, 'entrypoint.sh'), JSON.stringify({ packages: [
      { source: `npm:${name}@${current}`, extensions: [] }, 'npm:unrelated@1.0.0',
    ] }));
    writeFileSync(join(root, 'host/__tests__/pi-settings-packages.test.js'), `pkg.dependencies['${name}'], '${current}'\npiPackage.dependencies['${name}'], '${current}'\npiPackage.dependencies['unrelated'], '${current}'\n`);
    const result = spawnSync(process.execPath, [updater], { cwd: root, encoding: 'utf8',
      env: { ...process.env, PKG: name, CUR: current, LAT: latest } });
    assert.equal(result.status, 0, result.stderr);
    for (const path of ['preseed/agents/pi/package.json', 'preseed/npm-tools/package.json']) {
      const manifest = JSON.parse(readFileSync(join(root, path), 'utf8'));
      assert.equal(manifest.dependencies[name], latest);
      assert.equal(manifest.overrides[name], latest, 'the candidate lock must not resolve the previous override');
      assert.equal(manifest.dependencies.unrelated, current);
      assert.equal(manifest.overrides.unrelated, current);
    }
    assert.equal(readFileSync(join(root, 'host/__tests__/pi-settings-packages.test.js'), 'utf8'),
      `pkg.dependencies['${name}'], '${latest}'\npiPackage.dependencies['${name}'], '${latest}'\npiPackage.dependencies['unrelated'], '${current}'\n`,
      'named test-pin contract follows the candidate without changing an unrelated pin');
    assert.deepEqual(JSON.parse(readFileSync(join(root, 'entrypoint.sh'), 'utf8')), { packages: [
      { source: `npm:${name}@${latest}`, extensions: [] }, 'npm:unrelated@1.0.0',
    ] }, 'candidate startup pin changes without removing the adapter-owned extension filter');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
}

test('REQ-OPS-054 AC6: workflow discovery includes Open TUI and Hermes and excludes retired Usage and dedicated atomic owners', () => {
  const workflow = readFileSync(new URL('../../.github/workflows/bump-shadow-pins.yml', import.meta.url), 'utf8');
  const discovery = workflow.match(/PACKAGES=\$\(node -e '([^']+)'\)/)?.[1];
  if (!discovery) throw Error('Cannot extract the real manifest-based discovery program');
  const result = spawnSync(process.execPath, ['-e', discovery], {
    cwd: fileURLToPath(new URL('../../', import.meta.url)), encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  const names = JSON.parse(result.stdout);
  assert.ok(names.includes('pi-open-tui'));
  assert.ok(names.includes('pi-hermes-memory'));
  for (const name of ['pi-smart-compact', 'pi-smart-session', 'pi-smart-memory']) assert.ok(names.includes(name), name);
  assert.ok(!names.includes('codeflare-smart-memory'));
  for (const name of ['@narumitw/pi-usage', 'context-mode', '@earendil-works/pi-coding-agent']) {
    assert.ok(!names.includes(name), `${name} must not get an extension bump leg`);
  }
});

test('REQ-OPS-178: Shadow Pins reports Smart Compact qualification failure after restoring Actions commands', t => {
  const workflow = readFileSync(new URL('../../.github/workflows/bump-shadow-pins.yml', import.meta.url), 'utf8');
  const step = workflow.split('      - name: Qualify candidate in isolated container\n')[1]?.split('\n      - name:')[0];
  const script = step?.split('        run: |\n')[1]?.replace(/^          /gm, '');
  if (!script) throw Error('Cannot run the isolated qualification step');
  const cwd = fileURLToPath(new URL('../../', import.meta.url));
  const bin = mkdtempSync(join(tmpdir(), 'shadow-pins-runner-'));
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  // Model the isolation boundary: candidate output is untrusted, exit status is authoritative.
  writeFileSync(join(bin, 'docker'), '#!/bin/sh\nprintf candidate-log\nprintf candidate-stderr >&2\nexit "$RESULT"\n', { mode: 0o755 });
  writeFileSync(join(bin, 'Dockerfile'), 'FROM node:latest\n');
  const setup = spawnSync('bash', ['-e', '-c', script], { cwd: bin, encoding: 'utf8', env: {
    PATH: `${bin}:/usr/bin:/bin`, GITHUB_WORKSPACE: bin, PKG: 'pi-smart-session', LAT: '999.0.0', RESULT: '0',
  } });
  assert.equal(setup.status, 1, setup.stderr);
  assert.match(setup.stdout, /^::error .*pi-smart-session@999\.0\.0.*patch-pi-smart-compact-repair\.mjs/);
  assert.doesNotMatch(setup.stdout, /stop-commands|candidate-log|^::[a-f0-9-]+::$/m);
  for (const [pkg, status] of [['pi-smart-compact', 1], ['pi-smart-session', 1], ['pi-smart-memory', 1], ['pi-smart-compact', 0], ['pi-web-access', 17], ['@narumitw/pi-goal', 2], ['@gotgenes/pi-subagents', 0]]) {
    const result = spawnSync('bash', ['-e', '-c', script], { cwd, encoding: 'utf8', env: {
      PATH: `${bin}:/usr/bin:/bin`, GITHUB_WORKSPACE: cwd, PKG: pkg, LAT: '999.0.0', RESULT: String(status),
    } });
    assert.equal(result.status, status, result.stderr);
    const marker = result.stdout.match(/^::stop-commands::([a-f0-9-]+)$/m)?.[1];
    assert.ok(marker);
    const [muted, restored] = result.stdout.split(`\n::${marker}::\n`);
    assert.match(muted, /candidate-logcandidate-stderr$/);
    assert.equal(result.stderr, '');
    assert.doesNotMatch(muted, /::error/);
    if (status !== 0) {
      assert.match(restored, /^::error /);
      if (pkg.startsWith('pi-smart-')) assert.match(restored, /patch-pi-smart-compact-repair\.mjs/);
      assert.ok(restored.includes(`${pkg}@999.0.0`));
    } else {
      assert.doesNotMatch(restored, /::error/);
    }
  }
});
