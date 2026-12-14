import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

it('REQ-AGENT-272 AC3: the managed terminal rejects preflight drift before launching Pi', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'codeflare-pi-preflight-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const bundle = join(directory, 'dist/bundle');
  mkdirSync(join(bundle, 'chunks'), { recursive: true });
  const cli = join(bundle, 'cli.js');
  writeFileSync(cli, 'console.log("launched");');
  writeFileSync(join(bundle, 'chunks/chunk-A6IMDCBN.js'), 'export const changed = true;');
  const hook = new URL('../../image/pi-web/native-preflight.mjs', import.meta.url);
  for (const [candidate, expected] of [['1.10.0', /preflight boundary does not match/], ['0.0.0', /Unreviewed managed Pi/]]) {
    writeFileSync(join(directory, 'package.json'), JSON.stringify({ version: candidate }));
    const result = spawnSync(process.execPath, ['--import', hook.href, cli], { encoding: 'utf8' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, expected);
    assert.equal(result.stdout, '');
  }
});
