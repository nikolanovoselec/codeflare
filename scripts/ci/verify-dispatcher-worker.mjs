// Qualify the actual Vite output, not a second compilation of the source entry.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';

assert.equal(process.env.GITHUB_ACTIONS, 'true', 'Dispatcher build proof is CI-only');

const json = path => JSON.parse(readFileSync(path, 'utf8'));
const base = json('wrangler.size-check.json');
const resume = process.argv[2] === 'resume';
const directory = 'src/.cloudflare/output/v1/workers/default';
const built = json(`${directory}/worker.config.json`);
const { mainModule } = built.manifest;
assert.equal(base.main, 'src/index.ts');
assert.match(mainModule, /^[\w.-]+\.m?js$/);
assert.equal(built.name, base.name);
assert.equal(built.compatibilityDate, '2026-04-01');
assert.deepEqual(built.compatibilityFlags, [
  ...base.compatibility_flags, 'no_websocket_standard_binary_type', 'no_websocket_close_reason_byte_limit',
]);
assert.ok(built.compatibilityFlags.includes('nodejs_compat'));
assert.equal(built.exports.FlueOperatorAgent.type, 'durable-object');
assert.equal(built.exports.FlueOperatorAgent.storage, 'sqlite');
assert.ok(!built.exports.FlueOperatorAgent.state || built.exports.FlueOperatorAgent.state === 'created');
assert.deepEqual(base.migrations.map(m => m.tag), ['v1', 'v2', 'v3', 'v4']);
assert.ok(base.worker_loaders.some(loader => loader.binding === 'LOADER'));
assert.equal(base.assets.run_worker_first, true);

// Run the emitted modules with the candidate compatibility settings, no listener,
// no credentials and no outbound network. The probe is outside the upload tree.
const modules = readdirSync(`${directory}/bundle`, { recursive: true, withFileTypes: true })
  .filter(entry => !entry.isDirectory()).map(entry => {
    assert.ok(entry.isFile());
    const path = relative(`${directory}/bundle`, `${entry.parentPath}/${entry.name}`);
    assert.match(path, /^[\w./-]+\.(?:m?js|wasm)$/);
    return path;
  });
assert.ok(modules.includes(mainModule), 'Missing Cloudflare Build Output entry');
const probe = `
import assert from 'node:assert/strict';
import { DurableObject, exports as namespaces } from 'cloudflare:workers';
export { FlueOperatorAgent } from './${mainModule}';
import * as worker from './${mainModule}';
export default {
  async test(_controller, _env, ctx) {
    assert.deepEqual(Object.keys(worker).sort(), [
      'default', 'withSecurityHeaders', 'redirectWithHeaders', 'container', 'timekeeper', 'ContainerProxy',
      'OperatorRegistry', 'OperatorActivity', 'OperatorDispatcherCapability', 'OperatorInstalledDispatcherCapability',
      'OperatorDispatcherTail', 'OperatorRuntimeCapability', 'OperatorOwnerInferenceAuthority',
      'LlmInterceptor', 'GitHubInterceptor', 'EgressController', 'CloudflareBrowserInterceptor',
      'McpPortalInterceptor', 'FlueOperatorAgent',
    ].sort());
    assert.ok(worker.FlueOperatorAgent.prototype instanceof DurableObject);
    const stub = namespaces.FlueOperatorAgent.getByName('uncreated');
    const missing = await stub.fetch('https://flue.instance/entries');
    assert.equal(missing.status, 404);
    assert.ok(missing.headers.has('flue-protocol'));
    const pair = new WebSocketPair();
    assert.equal(pair[0].binaryType, 'arraybuffer');
    pair[1].accept();
    pair[1].close(1000, 'é'.repeat(80));
    assert.equal(typeof worker.default.scheduled, 'function');
    const request = path => worker.default.fetch(new Request('https://proof.invalid' + path), {
      KV: { get: async () => 'true' },
      ASSETS: { fetch: async () => new Response('static asset') },
    }, ctx);
    const health = await request('/api/health');
    assert.equal((await health.json()).status, 'ok');
    assert.equal((await request('/api/agents/Operator/proof')).status, 404);
    const asset = await request('/agents/Operator/proof');
    assert.equal(await asset.text(), 'static asset');
  },
};`;
const workerd = resolve('node_modules/.bin/workerd');
const args = ['test', 'proof.capnp'];
const options = { cwd: directory, stdio: 'inherit' };
function configure(scenario, phase) {
  const config = `using Workerd = import "/workerd/workerd.capnp";
const proof :Workerd.Config = (services = [
  (name = "internet", network = (allow = [])),
  (name = "store", disk = (path = "${scenario}", writable = true)),
  (name = "proof", worker = (
    compatibilityDate = ${JSON.stringify(built.compatibilityDate)},
    compatibilityFlags = ${JSON.stringify(built.compatibilityFlags)},
    durableObjectNamespaces = [
      (className = "FlueOperatorAgent", uniqueKey = "assessment", enableSql = true)
      ${resume ? ', (className = "ProofActivity", uniqueKey = "parent", enableSql = true)' : ''}
    ],
    durableObjectStorage = (localDisk = "store"),
    bindings = [${resume ? `
      (name = "OPERATOR_ACTIVITY", durableObjectNamespace = "ProofActivity"),
      (name = "LOADER", workerLoader = ()),
      (name = "PHASE", text = "${phase}"),
      (name = "SCENARIO", text = "${scenario}")` : ''}],
    modules = [
      ${resume ? '' : `(name = "probe.mjs", esModule = ${JSON.stringify(probe)}),`}
      ${[mainModule, ...modules.filter(p => p !== mainModule)].map(path =>
        `(name = "${path}", ${path.endsWith('.wasm') ? 'wasm' : 'esModule'} = embed "bundle/${path}")`).join(',\n')}
    ]
  ))
]);`;
  writeFileSync(`${directory}/proof.capnp`, config);
}

// Only the spawned synthetic workerd is interrupted, after its durable parent
// confirms the boundary. A startup crash, early exit or timeout cannot pass.
async function interruptAt(scenario) {
  const child = spawn(workerd, args, { cwd: directory, stdio: ['ignore', 'pipe', 'pipe'] });
  let checkpoint = false;
  for (const stream of [child.stdout, child.stderr]) {
    let tail = '';
    stream.on('data', chunk => {
      process.stdout.write(chunk);
      tail = tail.slice(-128) + chunk;
      if (!checkpoint && tail.includes(`DISPATCHER_CHECKPOINT:${scenario}`)) {
        checkpoint = child.kill('SIGKILL');
      }
    });
  }
  const signal = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (_, signal) => resolve(signal));
  });
  assert.ok(checkpoint && signal === 'SIGKILL', `Missing ${scenario} interruption`);
}

if (resume) {
  for (const scenario of ['tool', 'model']) {
    mkdirSync(`${directory}/${scenario}`);
    configure(scenario, 'start');
    await interruptAt(scenario);
    for (const phase of ['resume', 'reread']) {
      configure(scenario, phase);
      execFileSync(workerd, args, options);
    }
    console.log(`Verified cold ${scenario} recovery and repeated collection`);
  }
} else {
  mkdirSync(`${directory}/namespace`);
  configure('namespace', 'probe');
  execFileSync(workerd, args, options);
  // Only deployable modules reach the dry run. Wrangler owns the existing
  // assets, routes and migration history. No env binding for the new class.
  const candidate = {
    ...base,
    main: `${directory}/bundle/${mainModule}`,
    compatibility_date: built.compatibilityDate,
    compatibility_flags: built.compatibilityFlags,
    migrations: [...base.migrations, { tag: 'v5', new_sqlite_classes: ['FlueOperatorAgent'] }],
    rules: [{ type: 'ESModule', globs: ['**/*.js', '**/*.mjs'], fallthrough: true }],
  };
  writeFileSync('wrangler.dispatcher.json', JSON.stringify(candidate));
  console.log(`Verified ${candidate.main} (${modules.length} modules), main exports, routing and private SQLite namespace`);
}
