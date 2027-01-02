import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';

const HERE = dirname(fileURLToPath(import.meta.url));
const WRAPPER = resolve(
  HERE,
  '../../preseed/agents/claude/skills/safe-local-checks/scripts/safe-local-check.mjs',
);

function fixture(binaryName, body = 'printf "%s\\n" "$@" > "$SAFE_CHECK_CAPTURE"\n') {
  const root = mkdtempSync(join(tmpdir(), 'safe-local-check-'));
  const bin = join(root, 'node_modules', '.bin');
  mkdirSync(bin, { recursive: true });
  const executable = join(bin, binaryName);
  writeFileSync(executable, `#!/usr/bin/env bash\nset -eu\n${body}`, 'utf8');
  chmodSync(executable, 0o755);
  return root;
}

function run(root, args, env = {}) {
  const { NODE_TEST_CONTEXT: _runnerContext, ...environment } = process.env;
  return spawnSync(process.execPath, [WRAPPER, ...args], {
    cwd: root,
    encoding: 'utf8',
    env: {
      ...environment,
      SAFE_CHECK_CAPTURE: join(root, 'capture.txt'),
      ...env,
    },
  });
}

// REQ-AGENT-052 AC3/AC4: current ownership; historical test title unchanged.
describe('REQ-AGENT-052 AC6: managed safe local checks', () => {
  it('REQ-AGENT-052 AC3: disposable Node fixtures do not populate the session compile cache', t => {
    const root = fixture('unused');
    t.after(() => rmSync(root, { recursive: true, force: true }));
    writeFileSync(join(root, 'isolated.test.mjs'), `
      import { getCompileCacheDir } from 'node:module';
      import assert from 'node:assert/strict';
      import { execFileSync } from 'node:child_process';
      assert.equal(getCompileCacheDir(), undefined);
      execFileSync(process.execPath, ['-e', 'if (require("node:module").getCompileCacheDir()) process.exit(2)']);
    `);
    const result = run(root, ['node-test', 'isolated.test.mjs'], { NODE_COMPILE_CACHE: join(root, 'session-cache') });
    assert.equal(result.status, 0, result.stderr || result.stdout);
  });

  it('REQ-AGENT-369: reports missing packages outside the requested tail without granting installation', t => {
    const root = fixture('unused');
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const name = 'selected.test.mjs';
    writeFileSync(join(root, name), `import '@missing/check-helper/subpath';`);
    const pkg = join(root, 'node_modules', 'vitest');
    mkdirSync(pkg);
    writeFileSync(join(pkg, 'package.json'), JSON.stringify({ type: 'module', exports: { './node': './node.js' } }));
    writeFileSync(join(pkg, 'node.js'), `
      export function createVitest() {
        console.error("Error: Cannot find package 'agents' imported from /project/activity.ts");
        console.error('x'.repeat(70000));
        throw new Error('collection failed');
      }`);
    for (const [mode, missing] of [['node-test', '@missing/check-helper'], ['vitest', 'agents']]) {
      const check = run(root, [mode, '--tail=1', name]);
      assert.equal(check.status, 1);
      assert.equal(check.stdout.trimEnd().split('\n').length, 1);
      assert.match(check.stderr, /prepare_local_checks/);
      assert.ok(check.stderr.includes(mode) && check.stderr.includes(missing), check.stderr);
      assert.match(check.stderr, /approval|ask_user_question/);
      assert.doesNotMatch(check.stderr, /activity\.ts|subpath|npm install/);
      assert.equal(existsSync(join(root, 'node_modules', missing)), false);
    }
  });

  it('REQ-AGENT-369: does not offer package setup for generated files or successful tests', t => {
    const root = fixture('unused');
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const name = 'selected.test.mjs';
    for (const [code, status] of [[`import './missing.generated.mjs';`, 1],
      [`console.error("Cannot find package 'dummy'");`, 0],
      [`throw Error("Cannot find module '../build/foo'");`, 1],
      [`throw Error("Cannot find package 'https://example.test/installer'");`, 1]]) {
      writeFileSync(join(root, name), code);
      const check = run(root, ['node-test', '--tail=2', name]);
      assert.equal(check.status, status);
      assert.doesNotMatch(check.stderr, /prepare_local_checks/);
    }
  });

  it('tails bounded test output without hiding a failing exit status', () => {
    const root = fixture('unused');
    writeFileSync(join(root, 'sample.test.mjs'), `
      import test from 'node:test';
      test('tail', () => { console.log('discard this first line'); throw new Error('tail fixture failure'); });
    `);
    const full = run(root, ['node-test', 'sample.test.mjs']);
    const tailed = run(root, ['node-test', '--tail=8', 'sample.test.mjs']);
    assert.equal(full.status, 1);
    assert.match(full.stdout, /discard this first line/);
    assert.equal(tailed.status, 1);
    assert.match(tailed.stdout, /tail fixture failure/);
    assert.doesNotMatch(tailed.stdout, /discard this first line/);
    assert.ok(tailed.stdout.trimEnd().split('\n').length <= 8);
  });

  it('bounds tail drain when a detached helper still holds the output pipe', () => {
    const root = fixture('unused');
    const helperPid = join(root, 'helper.pid');
    const pkg = join(root, 'node_modules', 'vitest');
    mkdirSync(pkg);
    writeFileSync(join(pkg, 'package.json'), JSON.stringify({ type: 'module', exports: { './node': './node.js' } }));
    writeFileSync(join(root, 'held-pipe.test.mjs'), '');
    writeFileSync(join(pkg, 'node.js'), `
      export function createVitest() {}
      import { spawn } from 'node:child_process';
      import { writeFileSync } from 'node:fs';
      const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 8000)'], {
        detached: true, stdio: ['ignore', process.stdout, process.stderr],
      });
      writeFileSync(process.env.HELPER_PID, String(child.pid));
      child.unref();
      process.exit(0);
    `);
    const start = Date.now();
    try {
      const result = run(root, ['vitest', '--tail=8', 'held-pipe.test.mjs'], {
        SAFE_LOCAL_CHECK_TIMEOUT_MS: '1000', HELPER_PID: helperPid,
      });
      assert.equal(result.status, 124, result.stderr);
      assert.ok(existsSync(helperPid));
      assert.ok(Date.now() - start < 6000, 'timeout did not wait for the helper to exit');
    } finally {
      if (existsSync(helperPid)) {
        try { process.kill(Number(readFileSync(helperPid, 'utf8')), 'SIGTERM'); } catch { /* already exited */ }
      }
    }
  });

  it('runs only the exact Vitest file with one worker and no concurrent tests', () => {
    const root = fixture('unused');
    const pkg = join(root, 'node_modules', 'vitest');
    writeFileSync(join(root, 'package.json'), '{"type":"module"}');
    writeFileSync(join(root, 'vitest.node.config.ts'), '');
    mkdirSync(pkg);
    writeFileSync(join(pkg, 'package.json'), JSON.stringify({ type: 'module', exports: { './node': './node.js' } }));
    writeFileSync(join(pkg, 'node.js'), `
      import assert from 'node:assert/strict';
      import { once } from 'node:events';
      import { resolve } from 'node:path';
      import { Worker } from 'node:worker_threads';
      import { getCompileCacheDir } from 'node:module';
      export function createVitest(mode, options) {
        assert.equal(getCompileCacheDir(), undefined);
        assert.equal(mode, 'test');
        assert.equal(options.maxWorkers, 1);
        assert.equal(options.fileParallelism, false);
        assert.equal(options.maxConcurrency, 1);
        assert.equal(options.watch, false);
        assert.equal(options.coverage.enabled, false);
        assert.equal(options.config, process.env.EXPECT_NODE_SUITE ? resolve('vitest.node.config.ts') : undefined);
        return {
          async standalone() {},
          async globTestSpecifications() {
            return [{ moduleId: resolve('selected.test.ts') }, { moduleId: resolve('unselected.test.ts') }];
          },
          async runTestSpecifications(specifications) {
            assert.deepEqual(specifications.map(spec => spec.moduleId), [resolve('selected.test.ts')]);
            // Like Miniflare, a CommonJS eval worker inherits the runner's Node options.
            const worker = new Worker(\"require('node:worker_threads').parentPort.postMessage('selected test ran')\", { eval: true });
            const [message] = await once(worker, 'message');
            console.log(message);
            return { unhandledErrors: [], testModules: [{ state: () => 'passed', children: { allTests: () => [{}] } }] };
          },
          async close() {},
        };
      }
    `);
    for (const file of ['selected.test.ts', 'unselected.test.ts']) writeFileSync(join(root, file), '');
    const result = run(root, ['vitest', '--tail=12', 'selected.test.ts'], { NODE_COMPILE_CACHE: join(root, 'session-cache') });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.equal(result.stdout, 'selected test ran\n');
    const nodeSuite = run(root, ['vitest', '--node-suite', 'selected.test.ts'], { EXPECT_NODE_SUITE: '1' });
    assert.equal(nodeSuite.status, 0, nodeSuite.stderr);
    assert.equal(run(root, ['vitest', 'selected.test.ts', 'unselected.test.ts']).status, 2);
    assert.equal(run(root, ['vitest', 'selected.test.ts', '--watch']).status, 2);
    assert.equal(run(root, ['vitest', 'unselected.test.ts', '--tail=1']).status, 2);

    mkdirSync(join(root, '.git'));
    const nested = join(root, '..app');
    const nestedPkg = join(nested, 'node_modules', 'vitest');
    mkdirSync(nestedPkg, { recursive: true });
    const metadata = join(root, '..metadata');
    mkdirSync(metadata);
    writeFileSync(join(metadata, 'package.json'), '{}');
    symlinkSync(join(metadata, 'package.json'), join(nested, 'package.json'));
    for (const name of ['package.json', 'node.js']) {
      writeFileSync(join(nestedPkg, name), readFileSync(join(pkg, name), 'utf8').replace('selected test ran', 'nested test ran'));
    }
    for (const file of ['selected.test.ts', 'unselected.test.ts']) writeFileSync(join(nested, file), '');
    const nestedRun = run(nested, ['vitest', '--tail=1', 'selected.test.ts']);
    assert.equal(nestedRun.status, 0, nestedRun.stderr);
    assert.equal(nestedRun.stdout, 'nested test ran\n');
    rmSync(nestedPkg, { recursive: true });
    writeFileSync(join(metadata, 'package.json'), JSON.stringify({ devDependencies: { vitest: '5.1.2' } }));
    const hoisted = run(nested, ['vitest', '--tail=1', 'selected.test.ts']);
    assert.equal(hoisted.status, 0, hoisted.stderr);
    assert.equal(hoisted.stdout, 'selected test ran\n');
  });

  it('rejects premature Vitest exits during startup or teardown', () => {
    const root = fixture('unused');
    try {
      const pkg = join(root, 'node_modules', 'vitest');
      mkdirSync(pkg);
      writeFileSync(join(pkg, 'package.json'), JSON.stringify({ type: 'module', exports: { './node': './node.js' } }));
      writeFileSync(join(pkg, 'node.js'), `
        import { writeSync } from 'node:fs';
        import { resolve } from 'node:path';
        const interrupt = () => {
          writeSync(1, process.env.EXIT_KIND + ' ' + process.env.PENDING_PHASE + '\\n');
          if (process.env.EXIT_KIND === 'explicit') process.exit(0);
          return new Promise(() => {});
        };
        export function createVitest() {
          return {
            standalone: process.env.PENDING_PHASE === 'startup' ? interrupt : async () => {},
            async globTestSpecifications() { return [{ moduleId: resolve('selected.test.ts') }]; },
            async runTestSpecifications() {
              return { unhandledErrors: [], testModules: [{ state: () => 'passed', children: { allTests: () => [{}] } }] };
            },
            close: process.env.PENDING_PHASE === 'teardown' ? interrupt : async () => {},
          };
        }
      `);
      writeFileSync(join(root, 'selected.test.ts'), '');
      const unexpected = [];
      for (const kind of ['drain', 'explicit']) {
        for (const phase of ['startup', 'teardown']) {
          const { status, signal, stdout } = run(root, ['vitest', 'selected.test.ts'], {
            EXIT_KIND: kind, PENDING_PHASE: phase,
          });
          const scenario = `${kind} ${phase}`;
          assert.equal(stdout.trim(), scenario);
          if (signal || !Number.isInteger(status) || status === 0 || status === 124) {
            unexpected.push(`${scenario}: ${signal ?? `exit ${status}`}`);
          }
        }
      }
      assert.deepEqual(unexpected, []);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('refuses escaped and nonregular manifests for Vitest discovery', () => {
    const outside = fixture('unused');
    writeFileSync(join(outside, 'package.json'), '{}');
    const root = fixture('unused');
    mkdirSync(join(root, '.git'));
    writeFileSync(join(root, 'selected.test.ts'), '');
    const manifest = join(root, 'package.json');
    symlinkSync(join(outside, 'package.json'), manifest);
    const escaped = run(root, ['vitest', 'selected.test.ts']);
    assert.equal(escaped.status, 2);
    assert.match(escaped.stderr, /package manifest.*outside repository/);
    rmSync(manifest);
    mkdirSync(manifest);
    const nonregular = run(root, ['vitest', 'selected.test.ts']);
    assert.equal(nonregular.status, 2);
    assert.match(nonregular.stderr, /package manifest.*not a regular file/);
  });

  it('refuses a manifest when the opened handle resolves outside the repository', () => {
    const root = fixture('unused');
    const outside = fixture('unused');
    mkdirSync(join(root, '.git'));
    writeFileSync(join(root, 'selected.test.ts'), '');
    const manifest = join(root, 'package.json');
    writeFileSync(manifest, '{}');
    const preload = join(root, 'filesystem-fixture.mjs');
    writeFileSync(preload, `
      import fs from 'node:fs/promises';
      import { syncBuiltinESMExports } from 'node:module';
      const { open, realpath } = fs;
      let manifestFd;
      fs.open = async (path, ...args) => {
        const handle = await open(path, ...args);
        if (path === ${JSON.stringify(manifest)}) {
          manifestFd = handle.fd;
          handle.readFile = async () => { throw new Error('fixture manifest read was attempted'); };
        }
        return handle;
      };
      fs.realpath = (path, ...args) => manifestFd !== undefined && path === '/proc/self/fd/' + manifestFd
        ? Promise.resolve(${JSON.stringify(join(outside, 'package.json'))}) : realpath(path, ...args);
      syncBuiltinESMExports();
    `);
    const result = run(root, ['vitest', 'selected.test.ts'], { NODE_OPTIONS: `--import=${preload}` });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /package manifest.*outside repository/);
  });

  it('runs full-project Oxlint through the repository-local binary at low priority', () => {
    const root = fixture('oxlint', [
      'if [ "$#" -gt 0 ]; then printf "%s\\n" "$@" > "$SAFE_CHECK_CAPTURE"; else : > "$SAFE_CHECK_CAPTURE"; fi',
      'ps -o ni= -p $$ > "$SAFE_CHECK_NICENESS"',
      '',
    ].join('\n'));
    const result = run(root, ['oxlint'], {
      SAFE_CHECK_NICENESS: join(root, 'niceness.txt'),
    });

    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(join(root, 'capture.txt'), 'utf8'), '');
    assert.ok(Number(readFileSync(join(root, 'niceness.txt'), 'utf8').trim()) >= 10);
  });

  it('prefers the nearest repository-local copy for every supported analyzer', () => {
    for (const [name, args] of [
      ['oxlint', ['.']], ['eslint', ['.']], ['biome', ['check', '.']], ['prettier', ['--check', '.']],
    ]) {
      const root = fixture(name, 'exit 21\n');
      mkdirSync(join(root, '.git'));
      const nested = join(root, 'packages', 'app');
      const bin = join(nested, 'node_modules', '.bin');
      mkdirSync(bin, { recursive: true });
      writeFileSync(join(bin, name), '#!/bin/sh\nexit 23\n', { mode: 0o755 });
      const child = join(nested, 'src');
      mkdirSync(child);

      assert.equal(run(child, [name, ...args]).status, 23, `${name}: nearest analyzer must win`);
      assert.equal(run(root, [name, ...args]).status, 21, `${name}: local analyzer must win over image`);
    }
  });

  it('fails repository-only ESLint rather than resolving arbitrary PATH entries', () => {
    const parent = fixture('eslint', 'printf unexpected > "$SAFE_CHECK_CAPTURE"\nexit 23\n');
    const root = join(parent, 'repository');
    mkdirSync(join(root, '.git'), { recursive: true });
    const result = run(root, ['eslint', '--help'], {
      PATH: `${join(parent, 'node_modules', '.bin')}:${process.env.PATH}`,
    });

    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /repository-local eslint is not installed.*repository-only.*no image fallback/i);
    assert.equal(existsSync(join(root, 'capture.txt')), false, 'PATH analyzer must not start');
  });

  it('does not impose a file-count limit', () => {
    const root = fixture('oxlint');
    const files = Array.from({ length: 75 }, (_, index) => `src/file-${index}.ts`);
    const result = run(root, ['oxlint', ...files]);

    assert.equal(result.status, 0, result.stderr);
    const captured = readFileSync(join(root, 'capture.txt'), 'utf8').trim().split('\n');
    assert.equal(captured.length, 75);
    assert.deepEqual(captured, files);
  });

  it('rejects mutating analyzer flags before starting the binary', () => {
    for (const args of [
      ['oxlint', '--fix', 'src'],
      ['eslint', '-o', 'report.json', '.'],
      ['eslint', '--cache', '.'],
      ['eslint', '--cache-location=.cache/eslint', '.'],
      ['eslint', '--init'],
      ['biome', 'check', '--write', '.'],
      ['prettier', '--check', '--write', '.'],
    ]) {
      const root = fixture(args[0]);
      const result = run(root, args);

      assert.equal(result.status, 2, `${args.join(' ')} should be rejected`);
      assert.match(result.stderr, /read-only|not allowed/i);
      assert.equal(existsSync(join(root, 'capture.txt')), false, 'analyzer must not start');
      assert.equal(existsSync(join(root, 'report.json')), false, 'output file must not be created');
    }
  });

  it('fails repository-only ESLint rather than resolving outside the repository boundary', () => {
    const parent = fixture('eslint');
    const root = join(parent, 'repository');
    mkdirSync(join(root, '.git'), { recursive: true });
    const result = run(root, ['eslint', '--help']);

    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /repository-local eslint is not installed.*repository-only.*no image fallback/i);
    assert.equal(existsSync(join(root, 'capture.txt')), false, 'ancestor analyzer must not start');
  });

  it('fails missing repository ESLint without substituting available Oxlint', () => {
    const root = fixture('oxlint');
    mkdirSync(join(root, '.git'));
    const result = run(root, ['eslint', '.']);

    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /repository-local eslint is not installed.*repository-only.*no image fallback/i);
    assert.equal(existsSync(join(root, 'capture.txt')), false, 'Oxlint must not substitute for ESLint');
  });

  it('REQ-AGENT-192: missing tools point to approved setup, never download or accept an installation flag', t => {
    const root = mkdtempSync(join(tmpdir(), 'safe-local-check-missing-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    mkdirSync(join(root, '.git'));
    writeFileSync(join(root, 'empty.test.ts'), 'throw Error("no runner")');
    for (const args of [['biome', 'check', '.'], ['prettier', '--check', '.'], ['oxlint', '.'],
      ['ts-syntax', 'empty.test.ts'], ['vitest', 'empty.test.ts'], ['yaml', 'empty.test.ts']]) {
      const result = run(root, args);
      assert.equal(result.status, 2, result.stderr);
      assert.match(result.stderr, /prepare_local_checks/);
    }
    for (const args of [['install', 'vitest'], ['prepare', 'yaml', '--yes'], ['--install', 'oxlint']]) {
      assert.equal(run(root, args).status, 2);
    }
    assert.equal(existsSync(join(root, 'node_modules')), false);
    assert.equal(existsSync(join(root, 'package.json')), false);
  });

  it('does not expose arbitrary image tools as analyzer modes', () => {
    const root = mkdtempSync(join(tmpdir(), 'safe-local-check-unsupported-'));
    const result = run(root, ['esbuild', '--help']);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /unsupported analyzer/i);
  });

  it('requires Prettier check mode', () => {
    const root = fixture('prettier');
    const result = run(root, ['prettier', '.']);

    assert.equal(result.status, 2);
    assert.match(result.stderr, /--check/i);
  });

  it('terminates the analyzer process group at the managed deadline', () => {
    const root = fixture('eslint', 'sleep 5\n');
    const started = Date.now();
    const result = run(root, ['eslint', '.'], { SAFE_LOCAL_CHECK_TIMEOUT_MS: '50' });

    assert.equal(result.status, 124, result.stderr);
    assert.ok(Date.now() - started < 2_000, 'managed timeout should stop the fixture promptly');
  });

  it('runs Node syntax checks without a repository dependency', () => {
    const root = mkdtempSync(join(tmpdir(), 'safe-local-check-syntax-'));
    writeFileSync(join(root, 'valid.mjs'), 'export const value = 1;\n', 'utf8');
    writeFileSync(join(root, 'invalid.mjs'), 'export const = ;\n', 'utf8');
    const outside = join(tmpdir(), `safe-local-check-outside-${Date.now()}.mjs`);
    writeFileSync(outside, 'export const outside = true;\n', 'utf8');

    assert.equal(run(root, ['syntax', 'valid.mjs']).status, 0);
    assert.notEqual(run(root, ['syntax', 'invalid.mjs']).status, 0);
    const outsideResult = run(root, ['syntax', outside]);
    assert.equal(outsideResult.status, 2);
    assert.match(outsideResult.stderr, /outside repository/i);

    symlinkSync(outside, join(root, 'linked.mjs'));
    const linkedResult = run(root, ['syntax', 'linked.mjs']);
    assert.equal(linkedResult.status, 2);
    assert.match(linkedResult.stderr, /outside repository/i);
  });

  it('parses JSON and rejects files outside the repository', () => {
    const root = mkdtempSync(join(tmpdir(), 'safe-local-check-json-'));
    mkdirSync(join(root, '.git'));
    writeFileSync(join(root, 'valid.json'), '{"ok":true}\n', 'utf8');
    writeFileSync(join(root, 'invalid.json'), '{nope}\n', 'utf8');
    const outside = join(tmpdir(), `safe-local-check-outside-${Date.now()}.json`);
    writeFileSync(outside, '{"ok":true}\n', 'utf8');

    assert.equal(run(root, ['json', 'valid.json']).status, 0);
    assert.notEqual(run(root, ['json', 'invalid.json']).status, 0);
    const outsideResult = run(root, ['json', outside]);
    assert.equal(outsideResult.status, 2);
    assert.match(outsideResult.stderr, /outside repository/i);

    symlinkSync(outside, join(root, 'linked.json'));
    const linkedResult = run(root, ['json', 'linked.json']);
    assert.equal(linkedResult.status, 2);
    assert.match(linkedResult.stderr, /outside repository/i);
  });

  it('does not load parser dependencies from a parent node_modules', () => {
    const parent = mkdtempSync(join(tmpdir(), 'safe-local-check-parent-module-'));
    const root = join(parent, 'repository');
    const yamlPackage = join(parent, 'node_modules', 'yaml');
    mkdirSync(join(root, '.git'), { recursive: true });
    mkdirSync(yamlPackage, { recursive: true });
    writeFileSync(join(root, 'valid.yaml'), 'ok: [\n', 'utf8');
    writeFileSync(join(yamlPackage, 'package.json'), JSON.stringify({
      name: 'yaml',
      version: '1.0.0',
      main: 'index.js',
    }), 'utf8');
    writeFileSync(join(yamlPackage, 'index.js'), 'module.exports = { parseDocument: () => ({ errors: [] }) };\n', 'utf8');

    const result = run(root, ['yaml', 'valid.yaml']);
    assert.equal(result.status, 2, result.stderr);
    assert.notEqual(result.stderr, '', 'invalid YAML must fail rather than use the permissive ancestor parser');
  });

  it('prefers repository-local YAML over the image parser', () => {
    const root = mkdtempSync(join(tmpdir(), 'safe-local-check-local-yaml-'));
    const packageRoot = join(root, 'node_modules', 'yaml');
    mkdirSync(join(root, '.git'));
    mkdirSync(packageRoot, { recursive: true });
    writeFileSync(join(root, 'valid.yaml'), 'ok: true\n', 'utf8');
    writeFileSync(join(packageRoot, 'package.json'), JSON.stringify({ name: 'yaml', main: 'index.cjs' }), 'utf8');
    writeFileSync(join(packageRoot, 'index.cjs'), "module.exports = { parseDocument: () => ({ errors: [new Error('local YAML diagnostic')] }) };\n", 'utf8');

    const result = run(root, ['yaml', 'valid.yaml']);
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /local YAML diagnostic/);
  });

  it('REQ-AGENT-192 AC1: prefers a repository-local TypeScript syntax parser', () => {
    const root = mkdtempSync(join(tmpdir(), 'safe-local-check-typescript-'));
    const packageRoot = join(root, 'node_modules', 'esbuild');
    mkdirSync(join(root, '.git'));
    mkdirSync(packageRoot, { recursive: true });
    writeFileSync(join(root, 'valid.ts'), 'const value: number = 1;\n', 'utf8');
    writeFileSync(join(packageRoot, 'package.json'), JSON.stringify({ name: 'esbuild', main: 'index.cjs' }), 'utf8');
    writeFileSync(join(packageRoot, 'index.cjs'), `module.exports = { transform: async (source, options) => {
      require('node:fs').writeFileSync(process.env.SAFE_CHECK_CAPTURE, JSON.stringify({ source, loader: options.loader }));
    } };\n`, 'utf8');

    const result = run(root, ['ts-syntax', 'valid.ts']);

    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(readFileSync(join(root, 'capture.txt'), 'utf8')), {
      source: 'const value: number = 1;\n',
      loader: 'ts',
    });
  });

  it('runs explicit Node test files through the bounded process wrapper', () => {
    const root = mkdtempSync(join(tmpdir(), 'safe-local-check-node-test-'));
    mkdirSync(join(root, '.git'));
    writeFileSync(join(root, 'passing.test.mjs'), [
      "import test from 'node:test';",
      "import assert from 'node:assert/strict';",
      "test('passes', () => assert.equal(2 + 2, 4));",
      '',
    ].join('\n'), 'utf8');

    const result = run(root, ['node-test', 'passing.test.mjs']);

    assert.equal(result.status, 0, result.stderr);

    const directoryResult = run(root, ['node-test', '.']);
    assert.equal(directoryResult.status, 2);
    assert.match(directoryResult.stderr, /regular file/i);
  });

  it('runs Bash syntax checks through the managed process wrapper', () => {
    const root = mkdtempSync(join(tmpdir(), 'safe-local-check-shell-'));
    mkdirSync(join(root, '.git'));
    writeFileSync(join(root, 'valid.sh'), 'case "$1" in ok) echo ok;; esac\n', 'utf8');
    writeFileSync(join(root, 'invalid.sh'), 'if true; then echo ok\n', 'utf8');

    assert.equal(run(root, ['shell-syntax', 'valid.sh']).status, 0);
    assert.notEqual(run(root, ['shell-syntax', 'invalid.sh']).status, 0);
  });

  it('checks package lock consistency without running package scripts', () => {
    const root = mkdtempSync(join(tmpdir(), 'safe-local-check-lock-'));
    mkdirSync(join(root, '.git'));
    writeFileSync(join(root, 'package.json'), JSON.stringify({ dependencies: { leftpad: '1.0.0' } }), 'utf8');
    writeFileSync(join(root, 'package-lock.json'), JSON.stringify({
      lockfileVersion: 3,
      packages: {
        '': { dependencies: { leftpad: '1.0.0' } },
        'node_modules/leftpad': {
          version: '1.0.0',
          resolved: 'https://registry.npmjs.org/leftpad/-/leftpad-1.0.0.tgz',
          integrity: 'sha512-abc=',
        },
      },
    }), 'utf8');

    assert.equal(run(root, ['lock-consistency']).status, 0);
    writeFileSync(join(root, 'package-lock.json'), JSON.stringify({
      lockfileVersion: 3,
      packages: { '': { dependencies: { leftpad: '1.0.1' } } },
    }), 'utf8');
    assert.notEqual(run(root, ['lock-consistency']).status, 0);
  });
});
