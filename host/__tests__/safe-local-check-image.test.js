import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { it } from 'node:test';

const WRAPPER = '/codeflare/preseed/agents/claude/skills/safe-local-checks/scripts/safe-local-check.mjs';

// Absolute fallbacks are exercised only in the built container via CODEFLARE_IMAGE_TEST.
it('uses image-baked Oxlint without dependencies, ignores ancestor/PATH tools, and stays read-only', {
  skip: process.env.CODEFLARE_IMAGE_TEST !== '1',
}, () => {
  const parent = mkdtempSync(join(tmpdir(), 'safe-local-check-image-analyzer-'));
  const root = join(parent, 'repository');
  const bin = join(parent, 'node_modules', '.bin');
  mkdirSync(join(root, '.git'), { recursive: true });
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'oxlint'), '#!/bin/sh\nexit 23\n', { mode: 0o755 });
  const source = 'export const value = 1;\n';
  writeFileSync(join(root, 'valid.js'), source, 'utf8');
  const before = readdirSync(root).sort();
  const run = (args) => spawnSync(process.execPath, [WRAPPER, 'oxlint', ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
  });

  const result = run(['valid.js']);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readdirSync(root).sort(), before, 'no dependencies, locks, caches, or output files');
  assert.equal(readFileSync(join(root, 'valid.js'), 'utf8'), source);

  for (const flag of ['--fix', '--fix-suggestions', '--write', '--watch', '--output-file=report.json', '--cache', '--concurrency=2']) {
    const refused = run([flag, 'valid.js']);
    assert.equal(refused.status, 2, refused.stderr);
    assert.match(refused.stderr, /read-only|not allowed/i);
    assert.deepEqual(readdirSync(root).sort(), before);
    assert.equal(readFileSync(join(root, 'valid.js'), 'utf8'), source);
  }

  writeFileSync(join(root, 'invalid.js'), 'debugger;\n', 'utf8');
  const diagnostic = run(['--deny', 'no-debugger', 'invalid.js']);
  assert.equal(diagnostic.status, 1, diagnostic.stderr);
  assert.match(diagnostic.stdout + diagnostic.stderr, /debugger/i);
  assert.deepEqual(readdirSync(root).sort(), [...before, 'invalid.js'].sort());
  assert.equal(readFileSync(join(root, 'invalid.js'), 'utf8'), 'debugger;\n');
});
it('REQ-AGENT-192 AC4: supported image analyzers work without project dependencies', {
  skip: process.env.CODEFLARE_IMAGE_TEST !== '1',
}, () => {
  for (const name of ['oxlint', 'biome', 'prettier']) {
    const parent = mkdtempSync(join(tmpdir(), 'safe-local-check-image-bin-'));
    const root = join(parent, 'repository');
    const bin = join(parent, 'node_modules', '.bin');
    mkdirSync(join(root, '.git'), { recursive: true });
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, name), '#!/bin/sh\nexit 23\n', { mode: 0o755 });
    writeFileSync(join(root, 'valid.js'), 'export const value = 1;\n', 'utf8');
    const before = readdirSync(root).sort();
    const args = name === 'biome' ? ['check', 'valid.js'] : name === 'prettier' ? ['--check', 'valid.js'] : ['valid.js'];
    const result = spawnSync(process.execPath, [WRAPPER, name, ...args], {
      cwd: root, encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
    });

    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(readdirSync(root).sort(), before, 'no repository dependencies or outputs created');
    assert.equal(readFileSync(join(root, 'valid.js'), 'utf8'), 'export const value = 1;\n');
  }
});

it('requires repository-installed ESLint without substituting an image analyzer', {
  skip: process.env.CODEFLARE_IMAGE_TEST !== '1',
}, () => {
  const root = mkdtempSync(join(tmpdir(), 'safe-local-check-image-eslint-'));
  mkdirSync(join(root, '.git'));
  writeFileSync(join(root, 'valid.js'), 'export const value = 1;\n', 'utf8');
  const before = readdirSync(root).sort();
  const result = spawnSync(process.execPath, [WRAPPER, 'eslint', 'valid.js'], {
    cwd: root, encoding: 'utf8',
  });
  assert.equal(result.status, 2, result.stderr);
  assert.match(result.stderr, /repository-local eslint is not installed/i);
  assert.deepEqual(readdirSync(root).sort(), before);
  assert.equal(readFileSync(join(root, 'valid.js'), 'utf8'), 'export const value = 1;\n');
});

it('runs image-provided Node and Bash syntax checks without repository dependencies', {
  skip: process.env.CODEFLARE_IMAGE_TEST !== '1',
}, () => {
  const root = mkdtempSync(join(tmpdir(), 'safe-local-check-image-shell-'));
  mkdirSync(join(root, '.git'));
  writeFileSync(join(root, 'valid.js'), 'export const value = 1;\n', 'utf8');
  writeFileSync(join(root, 'valid.sh'), 'echo ready\n', 'utf8');
  const before = readdirSync(root).sort();
  for (const args of [['syntax', 'valid.js'], ['shell-syntax', 'valid.sh']]) {
    const result = spawnSync(process.execPath, [WRAPPER, ...args], { cwd: root, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(readdirSync(root).sort(), before);
  }
});

it('parses YAML using the image library without dependencies or repository mutation', {
  skip: process.env.CODEFLARE_IMAGE_TEST !== '1',
}, () => {
  const root = mkdtempSync(join(tmpdir(), 'safe-local-check-image-yaml-'));
  mkdirSync(join(root, '.git'));
  const valid = 'ok: true\n';
  const invalid = 'ok: [\n';
  writeFileSync(join(root, 'valid.yaml'), valid, 'utf8');
  writeFileSync(join(root, 'invalid.yaml'), invalid, 'utf8');
  const before = readdirSync(root).sort();
  const run = (file) => spawnSync(process.execPath, [WRAPPER, 'yaml', file], { cwd: root, encoding: 'utf8' });

  const result = run('valid.yaml');
  assert.equal(result.status, 0, result.stderr);
  const diagnostic = run('invalid.yaml');
  assert.equal(diagnostic.status, 2, diagnostic.stderr);
  assert.match(diagnostic.stderr, /invalid.yaml/);
  assert.deepEqual(readdirSync(root).sort(), before);
  assert.equal(readFileSync(join(root, 'valid.yaml'), 'utf8'), valid);
  assert.equal(readFileSync(join(root, 'invalid.yaml'), 'utf8'), invalid);
});

it('REQ-AGENT-192 AC2-AC3: parses TypeScript without project dependencies or repository writes', {
  skip: process.env.CODEFLARE_IMAGE_TEST !== '1',
}, () => {
  const root = mkdtempSync(join(tmpdir(), 'safe-local-check-image-'));
  mkdirSync(join(root, '.git'));
  writeFileSync(join(root, 'valid.ts'), 'const value: number = 1;\n', 'utf8');
  const before = readdirSync(root).sort();
  assert.deepEqual(before, ['.git', 'valid.ts']);

  const result = spawnSync(process.execPath, [
    '/codeflare/preseed/agents/claude/skills/safe-local-checks/scripts/safe-local-check.mjs',
    'ts-syntax',
    'valid.ts',
  ], { cwd: root, encoding: 'utf8' });

  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readdirSync(root).sort(), before);
  assert.equal(readFileSync(join(root, 'valid.ts'), 'utf8'), 'const value: number = 1;\n');
});

it('runs an exact file with image-bundled Vitest and no repo installation', {
  skip: process.env.CODEFLARE_IMAGE_TEST !== '1',
}, () => {
  const repo = mkdtempSync(join(tmpdir(), 'safe-local-image-suite-'));
  mkdirSync(join(repo, '.git'));
  const incidental = join(repo, 'node_modules', 'vitest');
  mkdirSync(incidental, { recursive: true });
  writeFileSync(join(incidental, 'node.cjs'), "throw new Error('an incidental ancestor runner must not execute');\n");
  const root = join(repo, 'nested');
  mkdirSync(root);
  writeFileSync(join(root, 'package.json'), '{}');
  writeFileSync(join(root, 'vitest.config.mjs'), "import { defineConfig } from 'vitest/config'; export default defineConfig({});\n");
  const receipt = join(root, 'selected-ran.txt');
  writeFileSync(join(root, 'selected.test.mjs'), `
    import { writeFileSync } from 'node:fs';
    import { test } from 'vitest';
    test('bundled runner executes the selected test', () => writeFileSync(${JSON.stringify(receipt)}, 'selected'));
  `);
  writeFileSync(join(root, 'unselected.test.mjs'), "throw new Error('an unselected test must not execute');\n");
  for (const exports of [{ './node': './node.cjs' }, { '.': './node.cjs' }]) {
    writeFileSync(join(incidental, 'package.json'), JSON.stringify({ exports }));
    writeFileSync(receipt, 'not run');
    const result = spawnSync(process.execPath, [WRAPPER, 'vitest', 'selected.test.mjs'], { cwd: root, encoding: 'utf8' });
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    assert.equal(readFileSync(receipt, 'utf8'), 'selected');
  }
});

it('runs the storage validator in Workers with a declared image-bundled Vitest plugin', {
  skip: process.env.CODEFLARE_IMAGE_TEST !== '1',
}, () => {
  const root = mkdtempSync(join(tmpdir(), 'safe-local-image-workers-'));
  try {
    mkdirSync(join(root, '.git'));
    for (const directory of ['src/lib', 'src/routes/storage', 'src/__tests__/routes']) {
      mkdirSync(join(root, directory), { recursive: true });
    }
    const test = 'src/__tests__/routes/storage-validation.test.ts';
    for (const file of [test, 'src/routes/storage/validation.ts', 'src/lib/constants.ts', 'src/lib/error-types.ts']) {
      copyFileSync(join('/codeflare', file), join(root, file));
    }
    writeFileSync(join(root, 'vitest.config.ts'), `
      import { cloudflareTest } from '@cloudflare/vitest-plugin';
      import { defineConfig } from 'vitest/config';
      export default defineConfig({
        plugins: [cloudflareTest({ miniflare: {
          compatibilityDate: '2026-02-05', bindings: { SMOKE_RUNTIME: 'workers' },
        } })],
        test: { setupFiles: ['./workers-setup.mjs'] },
      });
    `);
    writeFileSync(join(root, 'workers-setup.mjs'), `
      import { env } from 'cloudflare:workers';
      if (env.SMOKE_RUNTIME !== 'workers') throw new Error('expected the Workers smoke binding');
    `);
    const plugin = '@cloudflare/vitest-plugin';
    const pins = { vitest: '5.1.2', [plugin]: '1.6.1' };
    const declare = (devDependencies) => writeFileSync(join(root, 'package.json'), JSON.stringify({
      type: 'module', devDependencies,
    }));
    const bakedWrapper = '/opt/codeflare/agent-seed-bake/default/.claude/skills/safe-local-checks/scripts/safe-local-check.mjs';
    const run = () => spawnSync(process.execPath, [bakedWrapper, 'vitest', test], { cwd: root, encoding: 'utf8' });
    declare(pins);
    const before = readdirSync(root).sort();
    const result = run();
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    assert.deepEqual(readdirSync(root).sort(), before, 'no dependency install or repository cache');
    for (const declarations of [
      { vitest: pins.vitest },
      { ...pins, [plugin]: '0.0.0' },
      { [plugin]: pins[plugin] },
      { ...pins, vitest: '0.0.0' },
      { vitest: pins.vitest, ['__proto__']: { [plugin]: pins[plugin] } },
      { [plugin]: pins[plugin], ['__proto__']: { vitest: pins.vitest } },
    ]) {
      declare(declarations);
      const refused = run();
      assert.notEqual(refused.status, 0, JSON.stringify(declarations));
      assert.match(refused.stderr, /Cannot find package '@cloudflare\/vitest-plugin'/);
      assert.deepEqual(readdirSync(root).sort(), before);
    }
    declare(pins);
    const localPlugin = join(root, 'node_modules', plugin);
    mkdirSync(dirname(localPlugin), { recursive: true });
    symlinkSync(join(root, 'removed-plugin'), localPlugin);
    const dangling = run();
    assert.notEqual(dangling.status, 0, `${dangling.stdout}\n${dangling.stderr}`);
    assert.match(dangling.stderr, /Cannot find package '@cloudflare\/vitest-plugin'/);
    rmSync(localPlugin);
    mkdirSync(localPlugin);
    const manifest = join(localPlugin, 'package.json');
    writeFileSync(manifest, JSON.stringify({ exports: './missing.mjs' }));
    const broken = run();
    assert.notEqual(broken.status, 0);
    assert.match(broken.stderr, /vitest-plugin\/missing\.mjs/);
    writeFileSync(manifest, JSON.stringify({ exports: './index.mjs' }));
    writeFileSync(join(localPlugin, 'index.mjs'), `
      export function cloudflareTest() { throw new Error('repository plugin selected'); }
    `);
    const preferred = run();
    assert.notEqual(preferred.status, 0);
    assert.match(preferred.stderr, /repository plugin selected/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
