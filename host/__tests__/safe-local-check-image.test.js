import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it } from 'node:test';

const WRAPPER = '/codeflare/preseed/agents/claude/skills/safe-local-checks/scripts/safe-local-check.mjs';

it('REQ-AGENT-052: restricted sessions test and package the starter without Git', {
  skip: process.env.CODEFLARE_IMAGE_TEST !== '1',
}, async t => {
  const { localBuildBlockReason } = await import('../../preseed/agents/pi/extensions/guard-helpers.ts');
  const { registerOperatorLifecycle } = await import('../../preseed/agents/pi/extensions/operator-lifecycle.ts');
  const { directOperatorRequest } = await import('../../web-ui/src/lib/operator-creation.ts');
  const cwd = mkdtempSync(join(tmpdir(), 'operator-standalone-'));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  mkdirSync(join(cwd, 'src'));
  for (const page of ['references/contract.md', 'templates/release-brief.md']) {
    const text = readFileSync(`/codeflare/preseed/agents/claude/skills/operator-authoring/${page}`, 'utf8');
    for (const [, path, data] of text.matchAll(/^```\w+ file=([\w./-]+)\n([\s\S]*?)^```$/gm)) {
      if (!path.startsWith('.github/')) writeFileSync(join(cwd, path), data);
    }
  }
  const { NODE_TEST_CONTEXT: _runnerContext, ...env } = process.env;
  const run = (...args) => {
    const command = `node ~/.pi/agent/skills/safe-local-checks/scripts/safe-local-check.mjs ${args.join(' ')}`;
    assert.equal(localBuildBlockReason(command, { existsSync: () => false }, cwd), undefined);
    const result = spawnSync(process.execPath, [WRAPPER, ...args], { cwd, env, encoding: 'utf8' });
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    return result.stdout;
  };
  const text = 'Create a working private Operator without a Git repository. Summarize releases from owner/project. Read only.';
  const scope = directOperatorRequest(text);
  assert.deepEqual(scope?.repositories, ['owner/project']);
  const compiler = JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8')).operatorCompiler.commit;
  for (const source of ['rpc', 'interactive']) {
    const events = {};
    let tool;
    const ctx = { cwd, sessionManager: { getSessionId: () => 'owner' } };
    registerOperatorLifecycle({ on(name, fn) { events[name] = fn; }, registerTool(definition) { tool = definition; } }, async (url, init) => {
      const grant = { id: 'one', revision: 0, compiler, scope };
      if (url.endsWith('/status')) return Response.json(grant);
      const files = await new Request(url, init).formData();
      const provenance = JSON.parse(await files.get('operator-provenance.json').text());
      assert.equal(provenance.compilerCommit, compiler);
      assert.equal(provenance.origin, 'local');
      return Response.json({ ...grant, revision: 1, enabled: false, build: `${provenance.manifestDigest}.${provenance.bundleDigest}` });
    });
    const submission = `3.${Date.now() * 1000}.${crypto.randomUUID()}`;
    await events.input({ source, text: `${text}\n[codeflare-request:${submission}]` }, ctx);
    const call = async input => (await tool.execute('image', input, undefined, undefined, ctx)).content[0].text;
    assert.equal(JSON.parse(await call({ action: 'status' })).compiler, compiler);
    const output = run('node-test', '--tail=40', 'test.mjs');
    const digest = /tested source: ([0-9a-f]{64})/.exec(output)?.[1];
    assert.ok(digest, output);
    const { directory, build } = JSON.parse(run('operator-build', digest));
    const result = JSON.parse(await call({ action: 'install', directory, build }));
    assert.equal(result.build, build);
    assert.equal(result.enabled, false);
    assert.equal(existsSync(join(cwd, '.git')), false);
    assert.equal(existsSync(join(cwd, 'compiler')), false);
  }
});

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

it('REQ-AGENT-052 AC3: low-priority bundled Vitest resolves TypeBox in config and tests, preferring local exports', {
  skip: process.env.CODEFLARE_IMAGE_TEST !== '1' && !existsSync('/opt/codeflare/npm-tools/node_modules/vitest'),
}, t => {
  const root = mkdtempSync(join(tmpdir(), 'safe-local-typebox-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, '.git'));
  const wrapper = fileURLToPath(new URL('../../preseed/agents/claude/skills/safe-local-checks/scripts/safe-local-check.mjs', import.meta.url));
  const imports = `import { Type } from 'typebox'; import { Value } from 'typebox/value';`;
  writeFileSync(join(root, 'vitest.node.config.ts'), `
    ${imports}
    import { defineConfig } from 'vitest/config';
    export default defineConfig({ test: { env: { CONFIG_RESULT: String(Value.Check(Type.String(), 'ok')) } } });
  `);
  writeFileSync(join(root, 'check.test.ts'), `
    ${imports}
    import { getPriority } from 'node:os';
    import { test, expect } from 'vitest';
    test('checks the same schema in the worker', () => {
      expect(getPriority()).toBeGreaterThanOrEqual(10);
      expect(process.env.CONFIG_RESULT).toBe(process.env.EXPECTED);
      expect(String(Value.Check(Type.String(), 'ok'))).toBe(process.env.EXPECTED);
      expect(Value.Check(Type.String(), 42)).toBe(false);
    });
  `);
  const check = expected => {
    const { NODE_TEST_CONTEXT: _runnerContext, ...env } = process.env;
    const result = spawnSync(process.execPath, [wrapper, 'vitest', '--node-suite', 'check.test.ts'], {
      cwd: root, encoding: 'utf8', env: { ...env, EXPECTED: expected },
    });
    assert.equal(result.status, 0, result.stdout + result.stderr);
  };
  check('true');
  assert.equal(existsSync(join(root, 'node_modules')), false);
  const local = join(root, 'node_modules', 'typebox');
  mkdirSync(local, { recursive: true });
  writeFileSync(join(local, 'package.json'), JSON.stringify({ exports: { '.': './index.mjs', './value': './index.mjs' } }));
  writeFileSync(join(local, 'index.mjs'), `export const Type = { String: () => 'local' };
    export const Value = { Check: (schema, input) => input === 'ok' ? schema : false };`);
  check('local');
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

it('REQ-AGENT-354: image linters catch shell and workflow mistakes without rewriting files', {
  skip: process.env.CODEFLARE_IMAGE_TEST !== '1',
}, t => {
  const cwd = mkdtempSync(join(tmpdir(), 'image-linters-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, '.git'));
  mkdirSync(join(cwd, '.github/workflows'), { recursive: true });
  const workflow = 'on: push\njobs:\n  check:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo ok\n';
  for (const [mode, file, valid, invalid, diagnostic] of [
    ['shellcheck', 'check.sh', '#!/bin/sh\necho "$1"\n', '#!/bin/sh\necho $1\n', /SC2086/],
    ['actionlint', '.github/workflows/check.yml', workflow, workflow.replace('echo ok', 'echo ${{ bogus.value }}'), /bogus/],
  ]) {
    const run = (...files) => spawnSync(process.execPath, [WRAPPER, mode, ...files], { cwd, encoding: 'utf8',
      env: { ...process.env, SHELLCHECK_OPTS: '--exclude=SC2086' } });
    writeFileSync(join(cwd, file), valid);
    const clean = run(file);
    assert.equal(clean.status, 0, clean.stdout + clean.stderr);
    const other = file.replace('check.', 'bad.');
    writeFileSync(join(cwd, other), invalid);
    const bad = run(file, other);
    assert.notEqual(bad.status, 0);
    assert.match(bad.stdout + bad.stderr, diagnostic);
    assert.equal(readFileSync(join(cwd, other), 'utf8'), invalid);
    assert.equal(run('--fix', other).status, 2);
    assert.equal(run(file).status, 0, 'unlisted invalid files are not checked');
  }
});
