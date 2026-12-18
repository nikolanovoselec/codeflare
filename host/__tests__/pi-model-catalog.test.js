import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { enterpriseStartup, authorizedRoutes } from '../__fixtures__/enterprise-pi-startup.mjs';

const seed = new URL('../../preseed/agents/pi/', import.meta.url);
const inventory = JSON.parse(readFileSync(new URL('manifest.json', seed), 'utf8'));
const fast = { FAST_CLI_START: 'true', PI_OFFLINE: '1', PI_SKIP_VERSION_CHECK: '1' };
const allowed = { ENTERPRISE_MODE: 'active', ENTERPRISE_PI_PERSONAL_PROVIDERS: 'true' };

test.beforeEach(t => {
  const previous = process.env, argv = process.argv;
  t.after(() => { process.env = previous; process.argv = argv; });
});

// Exercise the extension through the public Pi lifecycle, using only the mode's delivered entrypoint.
async function launch(modelRegistry, { mode = 'tui', session = 'default', env = {}, reason = 'startup', child = false, args = [] } = {}) {
  process.env = { ...fast, SESSION_MODE: session, ...env };
  process.argv = ['node', 'pi', ...args];
  const events = new Map();
  const file = 'extensions/model-catalog.ts';
  if (inventory[file]?.modes.includes(session)) {
    const { default: install } = await import(new URL(file, seed));
    install({ on: (event, handler) => events.set(event, handler), getAllTools: () => child ? [{ name: 'ask_parent' }] : [] });
  }
  const ctx = { mode, modelRegistry, hasUI: true };
  const started = events.get('session_start')?.({ type: 'session_start', reason }, ctx);
  return { started, stop: () => events.get('session_shutdown')?.({ type: 'session_shutdown', reason: 'quit' }, ctx) };
}

function registry(refresh) {
  return {
    getAvailable: () => ['public', 'public', 'private', 'codeflare-gateway', 'plugin'].map(provider => ({ provider })),
    getRegisteredProviderIds: () => ['plugin'],
    getProvider: id => ({ id, refreshModelsAuth: id === 'private' ? 'credential' : id === 'codeflare-gateway' ? undefined : 'configured' }),
    refresh,
  };
}

test('REQ-AGENT-012 AC5: Code starts before discovery finishes', async () => {
  for (const options of [
    { mode: 'tui', session: 'default' },
    { mode: 'tui', session: 'advanced', env: { ...allowed, ENTERPRISE_PI_DEFAULT_SOURCE: 'pi-native', HERDR_ENV: '1' } },
  ]) {
    const pending = Promise.withResolvers();
    let request;
    const run = await launch(registry(options => { request = options; return pending.promise; }), options);
    assert.equal(await Promise.race([Promise.resolve(run.started).then(() => 'ready'), setImmediate('blocked')]), 'ready');
    assert.deepEqual(request?.providers, ['public']);
    assert.equal(request.allowNetwork, true);
    assert.equal(request.signal.aborted, false);
    assert.equal(process.env.PI_OFFLINE, '1');
    assert.equal(process.env.PI_SKIP_VERSION_CHECK, '1');
    await run.stop();
    assert.equal(request.signal.aborted, true);
    pending.reject(new Error('synthetic provider failure'));
    await setImmediate();
  }
});

test('REQ-AGENT-012 AC5: only permitted human Fast Start sessions contact public catalogs', async () => {
  const enterprise = { ENTERPRISE_MODE: 'active', ENTERPRISE_PI_DEFAULT_SOURCE: 'pi-native' };
  for (const options of [
    { env: enterprise }, { env: { ...enterprise, ENTERPRISE_PI_PERSONAL_PROVIDERS: 'false' } },
    { env: { ...enterprise, ENTERPRISE_PI_PERSONAL_PROVIDERS: 'yes' } },
    { env: { ...allowed, CODEFLARE_OPERATOR_SESSION: 'true' } }, { child: true },
    { args: ['--offline'] }, { mode: 'rpc', env: { CODEFLARE_PI_WEB_DAEMON: '1', PI_WEB_OFFLINE: '1' } },
    { env: { FAST_CLI_START: 'false' } }, { mode: 'print' }, { mode: 'rpc' }, { reason: 'reload' },
  ]) {
    const outbound = [];
    const run = await launch(registry(async request => { outbound.push(request); return { errors: new Map() }; }), options);
    await run.started;
    await setImmediate();
    assert.deepEqual(outbound, [], JSON.stringify(options));
  }
});

test('REQ-AGENT-012 AC5: Vibe discovery survives concurrent selector reads without changing auth, scope or custom providers', async t => {
  const root = process.env.OPERATOR_INFERENCE_TEST_SDK_ROOT ?? '/opt/codeflare/npm-tools/node_modules/@earendil-works/pi-coding-agent';
  const fixture = enterpriseStartup({ personalProviders: true, piDefaultSource: 'pi-native',
    auth: { 'openai-codex': { type: 'oauth', access: 'fixture', refresh: 'fixture', expires: 1 },
      openrouter: { type: 'api_key', key: 'fixture-only' } },
    settings: { defaultProvider: 'unrelated-provider', defaultModel: 'unrelated', enabledModels: ['unrelated-provider/unrelated'] } });
  t.after(fixture.cleanup);
  assert.equal(fixture.result.status, 0, fixture.result.stderr);
  const id = 'fixture-new-catalog-chat', provider = 'openai-codex';
  const models = fixture.readModels();
  models.providers[provider] = { modelOverrides: { [id]: { contextWindow: 500000 } } };
  writeFileSync(fixture.modelsPath, JSON.stringify(models));
  const authPath = join(fixture.agentDir, 'auth.json');
  const profile = () => [authPath, fixture.modelsPath, fixture.settingsPath].map(path => readFileSync(path, 'utf8'));
  const before = profile();
  const env = { ...allowed, ...fast, HOME: fixture.home, PI_CODING_AGENT_DIR: fixture.agentDir, CODEFLARE_PI_WEB_DAEMON: '1' };
  process.env = env;
  const requests = [];
  const sdk = pathToFileURL(join(root, 'dist/index.js')).href;
  const hooks = registerHooks({ resolve(specifier, context, next) {
    if (specifier === '@earendil-works/pi-coding-agent' && context.parentURL === new URL('extensions/model-catalog.ts', seed).href) {
      return { url: sdk, shortCircuit: true };
    }
    return next(specifier, context);
  } });
  t.after(() => hooks.deregister());
  let response, fetching;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    requests.push([new URL(url).pathname, new Headers(init.headers).has('authorization')]);
    fetching.resolve();
    return response.promise;
  });
  const { ModelRuntime, ModelRegistry } = await import(pathToFileURL(join(root, 'dist/index.js')).href);
  const open = () => ModelRuntime.create({ authPath, modelsPath: fixture.modelsPath, allowModelNetwork: false });
  const runtime = await open();
  const registry = new ModelRegistry(runtime);
  const available = () => registry.getAvailable().find(model => model.id === id && model.provider === provider);
  assert.equal(available(), undefined);
  // Vibe reads the local catalog as the selector opens. Pi cancels older
  // refreshes on that runtime, even when the newer operation is local-only.
  const refresh = registry.refresh.bind(registry);
  const start = async result => {
    fetching = Promise.withResolvers();
    response = Promise.withResolvers();
    const complete = Promise.withResolvers();
    registry.refresh = options => {
      const work = refresh(options);
      complete.resolve(work);
      return work;
    };
    const run = await launch(registry, { mode: 'rpc', session: 'advanced', env });
    assert.equal(await Promise.race([Promise.resolve(run.started).then(() => 'ready'), setImmediate('blocked')]), 'ready');
    await fetching.promise;
    await runtime.refresh({ allowNetwork: false });
    response.resolve(result);
    await complete.promise;
    await run.stop();
  };
  await start(Response.json([{ ...runtime.getModels(provider)[0], id, name: 'New model', contextWindow: 128000 }],
    { headers: { 'last-modified': 'Thu, 01 Jan 2099 00:00:00 GMT' } }));
  assert.equal(available()?.contextWindow, 500000);
  assert.deepEqual(requests, [[`/api/models/providers/${provider}`, false]]);
  assert.equal((await open()).getModel(provider, id)?.name, 'New model');
  // A later failed revalidation must leave cached and configured choices usable.
  t.mock.method(Date, 'now', () => Date.parse('2099-01-02T00:00:00Z'));
  await start(new Response(null, { status: 403 }));
  assert.equal(requests.length, 2);
  assert.equal(available()?.name, 'New model');
  assert.ok(registry.find('unrelated-provider', 'unrelated'));
  assert.deepEqual(runtime.getModels('codeflare-gateway').map(model => model.id), authorizedRoutes);
  assert.deepEqual(profile(), before);
});
