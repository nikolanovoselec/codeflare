import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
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

// Only candidate-image CI has the provisioner, network and disk-backed /tmp.
// A missing provisioner there is a failure, not a reason to skip qualification.
const imageOnly = { skip: process.env.CODEFLARE_IMAGE_TEST !== '1' };

function repository(t) {
  const parent = mkdtempSync(join(tmpdir(), 'safe-local-image-'));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const root = join(parent, 'repository');
  mkdirSync(join(root, '.git'), { recursive: true });
  return root;
}

function check(root, args, status = 0, overrides = {}) {
  const { NODE_TEST_CONTEXT: _runnerContext, ...env } = process.env;
  const result = spawnSync(process.execPath, [WRAPPER, ...args], {
    cwd: root, encoding: 'utf8', env: { ...env, ...overrides },
  });
  const output = result.stdout + result.stderr;
  assert.equal(result.status, status, `${args.join(' ')}: ${result.error ?? output}`);
  return output;
}

function expectReadOnly(root) {
  const entries = () => readdirSync(root, { recursive: true }).sort();
  const before = entries();
  const files = readdirSync(root, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name));
  const contents = files.map(file => readFileSync(file, 'utf8'));
  return () => {
    assert.deepEqual(entries(), before, 'no repository dependencies, manifests, caches or outputs');
    files.forEach((file, i) => assert.equal(readFileSync(file, 'utf8'), contents[i], file));
  };
}

async function prepare(root, args, { env, edits = [] } = {}) {
  const { planChecks, prepareChecks, findPrepared } = await import('/opt/codeflare/safe-checks/provision.mjs');
  const [mode] = args;
  const unchanged = expectReadOnly(root);
  const plan = await planChecks(root, mode);
  assert.equal(plan.directory, root);
  assert.equal(plan.mode, mode);
  assert.equal(plan.ready, false);
  assert.deepEqual([...plan.edits].sort(), edits);
  assert.ok(plan.id && plan.tools.length, 'the plan identifies the missing tools');
  assert.ok(plan.peakMiB > 0 && plan.freeMiB > 0, 'the plan reports disk requirements and capacity');
  assert.equal(await findPrepared(root, mode), undefined);
  assert.match(check(root, args, 2, env), /prepare_local_checks/);
  assert.equal(await findPrepared(root, mode), undefined, 'the wrapper never installs on its own');
  unchanged();

  // Stand in for approval of this exact plan, never for the runner itself.
  const prefix = await prepareChecks(plan);
  const location = realpathSync(prefix);
  assert.match(location, /^\/tmp\//);
  assert.ok(location !== root && !location.startsWith(`${root}/`), 'the install is separate from the checkout');
  assert.equal(await findPrepared(root, mode), prefix);
  assert.equal((await planChecks(root, mode)).ready, true);
  if (!edits.length) unchanged();
  return plan;
}

it('REQ-AGENT-192 AC4: supported image analyzers work without project dependencies', imageOnly, async t => {
  for (const [mode, flags] of [['oxlint', []], ['biome', ['check']], ['prettier', ['--check']]]) {
    await t.test(`${mode} ignores ancestor/PATH tools and stays read-only`, async t => {
      const root = repository(t);
      const bin = join(dirname(root), 'node_modules', '.bin');
      mkdirSync(bin, { recursive: true });
      writeFileSync(join(bin, mode), '#!/bin/sh\nexit 23\n', { mode: 0o755 });
      const env = { PATH: `${bin}:${process.env.PATH}` };
      writeFileSync(join(root, 'valid.js'), 'export const value = 1;\n');
      const unchanged = expectReadOnly(root);
      const args = [mode, ...flags, 'valid.js'];
      await prepare(root, args, { env });
      check(root, args, 0, env);
      unchanged();

      for (const flag of ['--fix', '--fix-suggestions', '--write', '--watch', '--output-file=report.json', '--cache', '--concurrency=2']) {
        assert.match(check(root, [mode, ...flags, flag, 'valid.js'], 2, env), /read-only|not allowed/i);
        unchanged();
      }
      if (mode === 'biome') assert.match(check(root, [mode, 'format', 'valid.js'], 2, env), /check/i);
      if (mode === 'prettier') assert.match(check(root, [mode, 'valid.js'], 2, env), /--check/i);
      unchanged();
      if (mode === 'oxlint') {
        writeFileSync(join(root, 'invalid.js'), 'debugger;\n');
        const afterAddingInvalid = expectReadOnly(root);
        assert.match(check(root, [mode, '--deny', 'no-debugger', 'invalid.js'], 1, env), /debugger/i);
        afterAddingInvalid();
      }
    });
  }
});

it('requires repository-installed ESLint without substituting an image analyzer', imageOnly, t => {
  const root = repository(t);
  writeFileSync(join(root, 'valid.js'), 'export const value = 1;\n');
  const unchanged = expectReadOnly(root);
  assert.match(check(root, ['eslint', 'valid.js'], 2), /repository-local eslint is not installed/i);
  unchanged();
});

it('runs image-provided Node and Bash syntax checks without repository dependencies', imageOnly, t => {
  const root = repository(t);
  writeFileSync(join(root, 'valid.js'), 'export const value = 1;\n');
  writeFileSync(join(root, 'valid.sh'), 'echo ready\n');
  writeFileSync(join(root, 'plain.test.mjs'), `import test from 'node:test';
    test('plain Node', () => console.log('plain test executed'));`);
  writeFileSync(join(root, 'other.test.mjs'), "throw new Error('unselected');\n");
  const unchanged = expectReadOnly(root);
  check(root, ['syntax', 'valid.js']);
  check(root, ['shell-syntax', 'valid.sh']);
  assert.match(check(root, ['node-test', '--tail=40', 'plain.test.mjs']), /plain test executed/);
  unchanged();
});

it('runs a mixed project through the wrapper without preparing compatible project packages', imageOnly, async t => {
  const root = repository(t);
  const pins = JSON.parse(readFileSync('/codeflare/package-lock.json', 'utf8')).packages;
  const dependencies = { yaml: pins['node_modules/yaml'].version, typebox: pins['node_modules/typebox'].version };
  const packages = { '': { dependencies } };
  for (const name of Object.keys(dependencies)) packages[`node_modules/${name}`] = pins[`node_modules/${name}`];
  writeFileSync(join(root, 'package.json'), JSON.stringify({ dependencies }));
  writeFileSync(join(root, 'package-lock.json'), JSON.stringify({ lockfileVersion: 3, packages }));
  const local = join(root, 'node_modules', 'yaml');
  mkdirSync(local, { recursive: true });
  writeFileSync(join(local, 'package.json'), JSON.stringify({ name: 'yaml', version: dependencies.yaml }));
  writeFileSync(join(local, 'index.js'), 'module.exports = "project";');
  writeFileSync(join(root, 'mixed.test.mjs'), `import { test } from 'node:test';
    import assert from 'node:assert/strict';
    import local from 'yaml';
    import { Type } from 'typebox';
    test('both sources', () => { assert.equal(local, 'project'); assert.equal(Type.String().type, 'string'); });`);
  const args = ['node-test', 'mixed.test.mjs'];
  const { planChecks, prepareChecks } = await import('/opt/codeflare/safe-checks/provision.mjs');
  const unchanged = expectReadOnly(root);
  const plan = await planChecks(root, 'node-test');
  assert.deepEqual(plan.tools, [`typebox@${dependencies.typebox}`]);
  assert.ok(plan.peakMiB >= 12, 'covers the block-rounded TypeBox archive');
  await prepareChecks(plan);
  check(root, args);
  unchanged();

  // A test importing only the prepared package would succeed with a stale
  // prefix even after the other half of the approved tree stopped matching.
  writeFileSync(join(root, 'prepared.test.mjs'), "import 'typebox';\n");
  const prepared = ['node-test', 'prepared.test.mjs'];
  check(root, prepared);
  writeFileSync(join(local, 'package.json'), JSON.stringify({ name: 'yaml', version: '0.1.0' }));
  assert.match(check(root, prepared, 1), /Cannot find package 'typebox'/);
  rmSync(local, { recursive: true });
  assert.match(check(root, prepared, 1), /Cannot find package 'typebox'/);
});

it('parses YAML using the temporary library without dependencies or repository mutation', imageOnly, async t => {
  const root = repository(t);
  writeFileSync(join(root, 'valid.yaml'), 'ok: true\n');
  writeFileSync(join(root, 'invalid.yaml'), 'ok: [\n');
  const unchanged = expectReadOnly(root);
  const args = ['yaml', 'valid.yaml'];
  await prepare(root, args);
  check(root, args);
  assert.match(check(root, ['yaml', 'invalid.yaml'], 2), /invalid.yaml/);
  unchanged();
});

it('REQ-AGENT-192 AC2-AC3: parses TypeScript without project dependencies or repository writes', imageOnly, async t => {
  const root = repository(t);
  writeFileSync(join(root, 'valid.ts'), 'const value: number = 1;\n');
  writeFileSync(join(root, 'invalid.ts'), 'const value: number = ;\n');
  const unchanged = expectReadOnly(root);
  const args = ['ts-syntax', 'valid.ts'];
  await prepare(root, args);
  check(root, args);
  assert.match(check(root, ['ts-syntax', 'invalid.ts'], 2), /invalid\.ts|unexpected/i);
  unchanged();
});

it('REQ-AGENT-052 AC3: low-priority temporary Vitest resolves TypeBox in config and tests, preferring local exports', imageOnly, async t => {
  const root = repository(t);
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
  const args = ['vitest', '--node-suite', 'check.test.ts'];
  const unchanged = expectReadOnly(root);
  const plan = await prepare(root, args, { env: { EXPECTED: 'true' } });
  const baseline = JSON.parse(readFileSync('/codeflare/package-lock.json', 'utf8'));
  for (const name of ['vitest', 'typebox']) {
    assert.ok(plan.tools.includes(`${name}@${baseline.packages[`node_modules/${name}`].version}`), name);
  }
  check(root, args, 0, { EXPECTED: 'true' });
  unchanged();

  const local = join(root, 'node_modules', 'typebox');
  mkdirSync(local, { recursive: true });
  writeFileSync(join(local, 'package.json'), JSON.stringify({ name: 'typebox', version: baseline.packages['node_modules/typebox'].version,
    exports: { '.': './index.mjs', './value': './index.mjs' } }));
  writeFileSync(join(local, 'index.mjs'), `export const Type = { String: () => 'local' };
    export const Value = { Check: (schema, input) => input === 'ok' ? schema : false };`);
  const withLocal = expectReadOnly(root);
  check(root, args, 0, { EXPECTED: 'local' });
  withLocal();
});

it('runs an exact file with temporary Vitest after approved manifest and lock setup', imageOnly, async t => {
  const repo = repository(t);
  const root = join(repo, 'nested');
  mkdirSync(root);
  writeFileSync(join(root, 'package.json'), '{}');
  const receipt = join(dirname(repo), 'selected-ran.txt');
  const selected = `
    import { writeFileSync } from 'node:fs';
    import { test } from 'vitest';
    test('executes the selected test', () => writeFileSync(${JSON.stringify(receipt)}, 'selected'));
  `;
  const unselected = "throw new Error('an unselected test must not execute');\n";
  writeFileSync(join(root, 'selected.test.mjs'), selected);
  writeFileSync(join(root, 'unselected.test.mjs'), unselected);
  const args = ['vitest', 'selected.test.mjs'];
  const plan = await prepare(root, args, { edits: ['package-lock.json', 'package.json'] });
  assert.deepEqual(readdirSync(repo).sort(), ['.git', 'nested']);
  assert.deepEqual(readdirSync(root).sort(), ['package-lock.json', 'package.json', 'selected.test.mjs', 'unselected.test.mjs']);
  assert.equal(readFileSync(join(root, 'selected.test.mjs'), 'utf8'), selected);
  assert.equal(readFileSync(join(root, 'unselected.test.mjs'), 'utf8'), unselected);
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'));
  const version = lock.packages['node_modules/vitest'].version;
  assert.ok(plan.tools.includes(`vitest@${version}`));
  assert.deepEqual(manifest, { devDependencies: { vitest: version } });
  assert.deepEqual(lock.packages[''].devDependencies, manifest.devDependencies);

  const unchanged = expectReadOnly(repo);
  const incidental = join(dirname(repo), 'node_modules', 'vitest');
  mkdirSync(incidental, { recursive: true });
  writeFileSync(join(incidental, 'node.cjs'), "throw new Error('an incidental ancestor runner must not execute');\n");
  for (const exports of [{ './node': './node.cjs' }, { '.': './node.cjs' }]) {
    writeFileSync(join(incidental, 'package.json'), JSON.stringify({ exports }));
    writeFileSync(receipt, 'not run');
    check(root, args);
    assert.equal(readFileSync(receipt, 'utf8'), 'selected');
    unchanged();
  }
});

function project(t, source) {
  const root = repository(t);
  for (const file of ['package.json', 'package-lock.json']) copyFileSync(join(source, file), join(root, file));
  return root;
}

async function runProject(root, file, edits = []) {
  writeFileSync(join(root, dirname(file), 'unselected.test.ts'), "throw new Error('an unselected test must not execute');\n");
  const args = ['vitest', file];
  await prepare(root, args, { edits });
  const unchanged = expectReadOnly(root);
  check(root, args);
  unchanged();
}

for (const bare of [false, true]) it(`REQ-AGENT-370: runs one Workers Vitest file using the root lock or a bare Wrangler project (bare=${bare})`, imageOnly, async t => {
  const root = bare ? repository(t) : project(t, '/codeflare');
  if (!bare) {
    // Use the committed application graph and test config, never the CI checkout's
    // node_modules or postinstall output. Only Wrangler's bindings are a fixture.
    for (const path of ['src', 'scripts', 'host/src', 'web-ui/src/lib', 'vitest.config.ts', 'vitest.node-suite.mjs']) {
      cpSync(join('/codeflare', path), join(root, path), { recursive: true });
    }
    assert.equal(existsSync(join(root, 'src/operators/dispatcher-oauth.generated.mjs')), false);
  }
  writeFileSync(join(root, 'wrangler.toml'), `name = "safe-check-fixture"
main = "worker.ts"
compatibility_date = "2026-02-05"
compatibility_flags = ["nodejs_compat"]
[vars]
MESSAGE = "from wrangler"
`);
  writeFileSync(join(root, 'worker.ts'), `export default { fetch(request, env) { return new Response(env.MESSAGE); } };`);
  const selected = bare ? 'selected.test.ts' : 'src/selected.test.ts';
  writeFileSync(join(root, selected), `
    import { expect, test, vi } from 'vitest';
    import { env } from 'cloudflare:workers';
    import worker from '${bare ? './worker' : '../worker'}';
    ${bare ? '' : `
    import app from './index';
    import { dispatcherOAuthRefresh } from './operators/dispatcher-sdk-storage';
    test('serves the real Worker and isolates pinned OAuth without running postinstall', async () => {
      vi.stubGlobal('fetch', () => { throw Error('Unexpected outbound request'); });
      try {
        const response = await app.fetch(new Request('https://example.test/robots.txt'), env, {});
        expect(response.status).toBe(200);
        expect(await response.text()).toContain('Disallow: /');
        const renew = id => {
          const signal = new AbortController().signal;
          const bindings = { ENTERPRISE_MODE: 'active', KV: { get: async () => 'active' }, EGRESS: { async fetch(request) {
            expect(request.url).toBe('https://auth.openai.com/api/accounts/oauth/token');
            expect(new URLSearchParams(await request.text()).get('refresh_token')).toBe(id);
            return Response.json({ access_token: id + '-new', refresh_token: id, expires_in: 3600, scope: 'openid chatgpt.tokens.use.direct' });
          } } };
          const refresh = dispatcherOAuthRefresh(bindings, 'openai', async () => {}, signal);
          return refresh({ type: 'oauth', clientId: 'fixture', refresh: id, access: 'expired', expires: 1 }, signal);
        };
        const replies = await Promise.all([renew('one'), renew('two')]);
        expect(replies.map(value => value.access)).toEqual(['one-new', 'two-new']);
      } finally { vi.unstubAllGlobals(); }
    });`}
    test('receives the configured binding', async () => {
      expect(await worker.fetch(new Request('https://example.test/'), env).text()).toBe('from wrangler');
    });
  `);
  await runProject(root, selected, bare ? ['package-lock.json', 'package.json', 'vitest.config.mjs'] : []);
});

it('REQ-AGENT-370: runs one Solid TSX Vitest file in jsdom using the web-ui lock and restores missing configuration offline', imageOnly, async t => {
  const root = project(t, '/codeflare/web-ui');
  const tests = 'src/__tests__';
  mkdirSync(join(root, tests), { recursive: true });
  for (const file of ['vitest.config.ts', `${tests}/setup.ts`]) copyFileSync(join('/codeflare/web-ui', file), join(root, file));
  const selected = `${tests}/selected.test.tsx`;
  writeFileSync(join(root, selected), `
    import { expect, test } from 'vitest';
    import { render } from '@solidjs/web';
    import { createSignal, flush } from 'solid-js';
    import { render as renderComponent, fireEvent } from '@solidjs/testing-library';
    test('renders JSX in the document', () => {
      const root = document.createElement('main');
      render(() => <button>ready</button>, root);
      expect(root.querySelector('button')?.textContent).toBe('ready');
    });
    test('the testing library shares the browser renderer and reactive runtime', () => {
      const [count, setCount] = createSignal(0);
      const view = renderComponent(() => <button onClick={() => setCount(1)}>Count {count()}</button>);
      fireEvent.click(view.getByRole('button', { name: 'Count 0' }));
      flush();
      expect(view.getByRole('button', { name: 'Count 1' }).textContent).toBe('Count 1');
      view.unmount();
    });
  `);
  await runProject(root, selected);
  const { planChecks, prepareChecks, findPrepared } = await import('/opt/codeflare/safe-checks/provision.mjs');
  const prefix = await findPrepared(root, 'vitest');
  rmSync(join(root, 'vitest.config.ts'));
  const repair = await planChecks(root, 'vitest');
  assert.deepEqual(repair.edits, ['vitest.config.mjs']);
  assert.deepEqual(repair.tools, []);
  assert.equal(repair.peakMiB, 0);
  await prepareChecks(repair, undefined, async () => assert.fail('configuration repair must not download packages'));
  assert.equal(await findPrepared(root, 'vitest'), prefix);
  const unchanged = expectReadOnly(root);
  check(root, ['vitest', selected]);
  unchanged();
});

it('REQ-AGENT-354: image linters catch shell and workflow mistakes without rewriting files', imageOnly, async t => {
  const workflow = 'on: push\njobs:\n  check:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo ok\n';
  for (const [mode, file, valid, invalid, diagnostic] of [
    ['shellcheck', 'check.sh', '#!/bin/sh\necho "$1"\n', '#!/bin/sh\necho $1\n', /SC2086/],
    ['actionlint', '.github/workflows/check.yml', workflow, workflow.replace('echo ok', 'echo ${{ bogus.value }}'), /bogus/],
  ]) {
    await t.test(mode, async t => {
      const root = repository(t);
      mkdirSync(join(root, '.github/workflows'), { recursive: true });
      const env = { SHELLCHECK_OPTS: '--exclude=SC2086' };
      const other = file.replace('check.', 'bad.');
      writeFileSync(join(root, file), valid);
      writeFileSync(join(root, other), invalid);
      const unchanged = expectReadOnly(root);
      const plan = await prepare(root, [mode, file], { env });
      const version = mode === 'shellcheck' ? '0.12.0'
        : JSON.parse(readFileSync('/codeflare/.github/workflow-tool-pins.json', 'utf8')).actionlint.version;
      assert.ok(plan.tools.includes(`${mode}@${version}`), `expected pinned ${mode} ${version}`);
      check(root, [mode, file], 0, env);
      assert.match(check(root, [mode, file, other], 1, env), diagnostic);
      check(root, [mode, '--fix', other], 2, env);
      check(root, [mode, file], 0, env);
      unchanged();
    });
  }
});
