// Run only in the final image build, with network access disabled.
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { basename, join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { createInterface } from 'node:readline';
import { createPiWebServices } from '/app/host/dist/pi-web-services.js';

const runtimeCache = process.env.NODE_COMPILE_CACHE;
assert.ok(runtimeCache, 'the image must configure its runtime Node compile cache');
const scratch = mkdtempSync('/tmp/codeflare-pi-web-warm-');
const cache = join(scratch, 'cache');
const home = join(scratch, 'home');
const cwd = join(home, 'workspace');
const runtimeDir = join(scratch, 'run');

async function measureStartup(observeBuildOutput) {
  mkdirSync(cwd, { recursive: true, mode: 0o700 });
  const services = createPiWebServices({ cwd, runtimeDir, profileRestored: () => true, observeBuildOutput });
  try {
    const start = performance.now();
    await services.start();
    const elapsed = performance.now() - start;
    const health = await services.request('/api/sessiond/health');
    assert.equal(health.ok, true);
    assert.equal(health.activeSessions, 0, 'image prewarm must not open a conversation');
    return Math.round(elapsed);
  } finally {
    // Stock launchers handle SIGTERM; Node flushes its cache on orderly exit.
    await services.close();
    rmSync(runtimeDir, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
}

async function verifyBakedCache(transforms) {
  const pending = new Set(transforms);
  let misses = 0;
  const entrypoints = new Map([
    ['pi-web-server.sh', '/dist/server/index.js'],
    ['pi-web-sessiond.sh', '/dist/server/sessiond.js'],
  ]);
  const accepted = new Set();
  Object.assign(process.env, {
    NODE_COMPILE_CACHE: runtimeCache,
    NODE_COMPILE_CACHE_READONLY: '1',
    NODE_DEBUG_NATIVE: 'COMPILE_CACHE',
    JITI_DEBUG: '1',
  });
  const elapsed = await measureStartup((launcher, stderr, stdout) => {
    // Build-only, disposable profile. Never forward process output.
    createInterface({ input: stdout }).on('line', raw => {
      const line = stripVTControlCharacters(raw);
      if (line.startsWith('[jiti] [cache] [miss] ')) misses++;
      if (line.startsWith('[jiti] [cache] [hit] ')) pending.delete(basename(line.split(' ~> ').at(-1)));
    });
    const entry = entrypoints.get(launcher);
    createInterface({ input: stderr }).on('line', line => {
      if (entry && line.startsWith('[compile cache] V8 code cache for ')
        && line.includes(`/node_modules/@jmfederico/pi-web${entry} was accepted,`)) accepted.add(launcher);
    });
  });
  for (const launcher of entrypoints.keys()) {
    assert.ok(accepted.has(launcher), `${launcher} did not accept its entrypoint from the read-only image cache`);
  }
  assert.equal(misses, 0, 'fresh Pi Web replay must not recompile Jiti extensions');
  assert.equal(pending.size, 0, 'fresh Pi Web replay must hit each baked Jiti transform');
  return elapsed;
}

// REQ-AGENT-339: check consumption, not just files left by the preceding run.
function verifyClassicReplay(replay, dependencies) {
  const trace = stripVTControlCharacters(replay.stdout).split('\n');
  assert.ok(!trace.some(line => line.startsWith('[jiti] [cache] [miss] ')), 'Classic Jiti replay missed');
  for (const path of dependencies) {
    assert.ok(trace.some(line => line.startsWith(`[jiti] [cache] [hit] ${path} ~> `)), `Classic did not reuse ${path}`);
  }
  const accepted = replay.stderr.split('\n').filter(line => line.startsWith('[compile cache] V8 code cache for ') && line.includes(' was accepted,'));
  for (const path of ['/pi-web/native-preflight.mjs', '/dist/bundle/cli.js', '/dist/bundle/cli-runtime.js']) {
    assert.ok(accepted.some(line => line.includes(`${path} was accepted,`)), `Classic did not accept ${path}`);
  }
  const chunks = accepted.filter(line => line.includes('/dist/bundle/chunks/')).length;
  assert.ok(chunks > 0, 'Classic must reuse CLI chunk bytecode');
  return chunks;
}

function warmClassic() {
  // Use the managed Node invocation, without a terminal ticket, writer or model call.
  // Import the lazy dependencies as libraries: do not register a second handover
  // factory or call MCP's settings migration during image construction.
  mkdirSync(cwd, { recursive: true, mode: 0o700 });
  const handoff = '/opt/codeflare/pi-web/handoff-extension.ts';
  const handover = '/opt/codeflare/pi-agent/extensions/session-handover.ts';
  const adapter = '/opt/codeflare/pi-agent/npm/node_modules/pi-mcp-adapter';
  const bridge = join(scratch, 'startup-dependencies.ts');
  writeFileSync(bridge, `import '${handover}';\nimport '${adapter}/pi-builtin-mcp.ts';\nimport '${adapter}/init.ts';\nimport '${adapter}/mcp-auth-flow.ts';\nexport default function () {}\n`);
  function launch(replay) {
    const env = { ...process.env, PI_CODING_AGENT_DIR: join(home, '.pi/agent') };
    if (!replay) {
      delete env.NODE_COMPILE_CACHE_READONLY;
      delete env.NODE_DEBUG_NATIVE;
      delete env.JITI_DEBUG;
    }
    const start = performance.now();
    const result = spawnSync(process.execPath, ['--import', '/opt/codeflare/pi-web/native-preflight.mjs', '/usr/local/bin/pi',
      '--no-extensions', '--extension', handoff, '--extension', bridge, '--list-models'],
      { cwd, env, encoding: 'utf8', timeout: 60_000, maxBuffer: 16 * 1024 * 1024 });
    assert.ifError(result.error);
    assert.equal(result.status, 0, 'Classic managed resource loading failed');
    assert.ok(!/^Error: Failed to load extension /m.test(stripVTControlCharacters(`${result.stdout}\n${result.stderr}`)),
      'Classic failed to load a startup dependency');
    return { ...result, ms: Math.round(performance.now() - start) };
  }
  const firstMs = launch(false).ms;
  const replay = launch(true);
  const chunks = verifyClassicReplay(replay, [handoff, handover, `${adapter}/pi-builtin-mcp.ts`, `${adapter}/onboarding-state.ts`,
    `${adapter}/init.ts`, `${adapter}/mcp-auth-flow.ts`]);
  console.log(JSON.stringify({ result: 'PI_CLASSIC_CACHE_WARMED', firstMs, replayMs: replay.ms, chunks }));
}

async function bakeCompileCache() {
  mkdirSync(cache, { mode: 0o700 });
  Object.assign(process.env, { TMPDIR: scratch, HOME: home, NODE_COMPILE_CACHE: cache, PI_OFFLINE: '1', PI_SKIP_VERSION_CHECK: '1' });
  const emptyCacheMs = await measureStartup();
  const bakedEntries = readdirSync(cache, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).length;
  assert.ok(bakedEntries > 0, 'stock services must produce reusable Node compile-cache entries');
  mkdirSync(runtimeCache, { recursive: true, mode: 0o700 });
  cpSync(cache, runtimeCache, { recursive: true });
  // Mirror entrypoint.sh: Jiti derives its cache from TMPDIR, not NODE_COMPILE_CACHE.
  const jiti = join(scratch, 'jiti');
  const transforms = readdirSync(jiti).filter(name => name.endsWith('.mjs'));
  assert.ok(transforms.length, 'stock service extensions must produce Jiti transforms');
  const imageJiti = '/opt/codeflare/jiti-cache';
  for (const name of transforms) cpSync(join(jiti, name), join(imageJiti, name));
  rmSync(jiti, { recursive: true });
  symlinkSync(imageJiti, jiti);
  const populatedCacheMs = await verifyBakedCache(transforms);
  console.log(JSON.stringify({ result: 'PI_WEB_COMPILE_CACHE_WARMED', bakedEntries, jitiTransforms: transforms.length, emptyCacheMs, populatedCacheMs }));
}

try {
  await bakeCompileCache();
  warmClassic();
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
