import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it } from 'node:test';
import { fileURLToPath } from 'node:url';

const read = path => JSON.parse(readFileSync(new URL(`../../preseed/${path}`, import.meta.url), 'utf8'));
const runtime = read('npm-tools/package.json');
const prewarm = read('agents/pi/package.json');
const sdkNames = ['@earendil-works/pi-agent-core', '@earendil-works/pi-ai', '@earendil-works/pi-tui'];
const version = runtime.dependencies['@earendil-works/pi-coding-agent'];

it('REQ-AGENT-271 AC3: locks the same Pi release and archive integrity in the runtime and prewarm trees', () => {
  const runtimeLock = read('npm-tools/package-lock.json').packages;
  const prewarmLock = read('agents/pi/package-lock.json').packages;
  assert.match(version, /^\d+\.\d+\.\d+$/);
  assert.equal(prewarm.dependencies['@earendil-works/pi-coding-agent'], version);
  assert.equal(prewarm.overrides['@earendil-works/pi-coding-agent'], version);
  for (const name of sdkNames) {
    assert.equal(runtime.devDependencies[name], version, name);
    assert.equal(prewarm.devDependencies[name], version, name);
  }
  for (const suffix of ['agent-core', 'ai', 'codemode', 'coding-agent', 'mcp', 'schema', 'telemetry', 'tui']) {
    const path = `node_modules/@earendil-works/pi-${suffix}`;
    assert.equal(runtimeLock[path].version, version, path);
    assert.equal(prewarmLock[path].version, version, path);
    assert.match(runtimeLock[path].integrity, /^sha512-/);
    assert.equal(runtimeLock[path].integrity, prewarmLock[path].integrity, path);
  }
});

it('REQ-AGENT-271 AC3: rejects missing or divergent SDK library pins in either manifest', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'codeflare-pi-library-pins-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const script = fileURLToPath(new URL('../../scripts/verify-pi-lockstep.mjs', import.meta.url));
  const verify = (tools, agent) => {
    const paths = [join(directory, 'runtime.json'), join(directory, 'prewarm.json')];
    writeFileSync(paths[0], JSON.stringify(tools));
    writeFileSync(paths[1], JSON.stringify(agent));
    return spawnSync(process.execPath, [script, ...paths], { encoding: 'utf8' });
  };
  const clean = verify(runtime, prewarm);
  assert.equal(clean.status, 0, clean.stderr);
  for (const name of sdkNames) {
    for (const target of [runtime, prewarm]) {
      const drift = { ...target, devDependencies: { ...target.devDependencies, [name]: target === runtime ? '0.0.0' : undefined } };
      const result = target === runtime ? verify(drift, prewarm) : verify(runtime, drift);
      assert.notEqual(result.status, 0, `${target.name}: ${name}`);
      assert.ok(result.stderr.includes(name), result.stderr);
    }
  }
});

it('REQ-AGENT-272 AC3: Classic Code Mode discovers and calls tools without inheriting the terminal probe', t => {
  const local = fileURLToPath(new URL('../../preseed/agents/pi/node_modules/@earendil-works/pi-coding-agent', import.meta.url));
  const sdk = existsSync(local) ? local : '/opt/codeflare/pi-agent/npm/node_modules/@earendil-works/pi-coding-agent';
  const directory = mkdtempSync(join(tmpdir(), 'classic-codemode-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  // Use the installed bundle and its actual data-URL worker, with an offline entry instead of the TUI.
  const bundle = join(directory, 'dist/bundle');
  mkdirSync(bundle, { recursive: true });
  symlinkSync(join(sdk, 'package.json'), join(directory, 'package.json'));
  symlinkSync(join(sdk, 'dist/bundle/chunks'), join(bundle, 'chunks'), 'dir');
  const cli = join(bundle, 'fixture.mjs');
  writeFileSync(cli, `
    import { readdirSync } from 'node:fs';
    import assert from 'node:assert/strict';
    const probe = globalThis[Symbol.for('codeflare.pi.nativePromptPending')];
    assert.equal(probe(), false);
    const entry = readdirSync(new URL('./chunks/', import.meta.url)).find(name => /^execute-.*[.]js$/.test(name));
    const { executeCodemode } = await import('./chunks/' + entry);
    const tools = ['chrome-devtools_evaluate_script', 'codeflare-portal-codeflare_enterprise_portal_codemode_execute'];
    const ctx = {
      sessionManager: { getBranch: () => [] },
      tools: tools.map(name => ({ name, description: 'Offline ' + name, parameters: { type: 'object' } })),
      executeTool: async name => ({ toolCall: { id: 'offline' }, result: { content: [{ type: 'text', text: 'Reached ' + name }] } }),
    };
    const code = [
      'const info = await api("chrome_devtools_evaluate_script", "codeflare_portal_codeflare_enterprise_portal_codemode_execute");',
      'const chrome = await tools.chrome_devtools_evaluate_script({});',
      'const portal = await tools.codeflare_portal_codeflare_enterprise_portal_codemode_execute({});',
      'return [info, chrome, portal];',
    ].join(' ');
    const result = await executeCodemode('test', { code }, undefined, undefined, ctx);
    const output = result.content.map(part => part.text).join(' ');
    assert.ok(!result.isError, output);
    for (const name of tools) {
      assert.ok(output.includes('Offline ' + name), output);
      assert.ok(output.includes('Reached ' + name), output);
    }
    assert.equal(probe(), false);
  `);
  const hook = new URL('../../image/pi-web/native-preflight.mjs', import.meta.url);
  const result = spawnSync(process.execPath, ['--import', hook.href, cli], { cwd: directory, encoding: 'utf8', timeout: 15000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
});

it('REQ-AGENT-272 AC3: the managed terminal rejects preflight drift before launching Pi', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'codeflare-pi-preflight-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const bundle = join(directory, 'dist/bundle');
  mkdirSync(join(bundle, 'chunks'), { recursive: true });
  const cli = join(bundle, 'cli.js');
  writeFileSync(cli, 'console.log("launched");');
  const hook = new URL('../../image/pi-web/native-preflight.mjs', import.meta.url);
  for (const [candidate, chunk] of [['1.10.0', 'A6IMDCBN'], ['1.11.0', 'MQWENWES'], ['1.12.0', 'I52WLI6L'], ['0.0.0', null]]) {
    if (chunk) writeFileSync(join(bundle, `chunks/chunk-${chunk}.js`), 'export const changed = true;');
    const expected = chunk ? /preflight boundary does not match/ : /Unreviewed managed Pi/;
    writeFileSync(join(directory, 'package.json'), JSON.stringify({ version: candidate }));
    const result = spawnSync(process.execPath, ['--import', hook.href, cli], { encoding: 'utf8' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, expected);
    assert.equal(result.stdout, '');
    if (chunk) rmSync(join(bundle, `chunks/chunk-${chunk}.js`));
  }
});
