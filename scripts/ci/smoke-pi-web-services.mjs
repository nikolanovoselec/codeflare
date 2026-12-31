// Non-deploy CI only: this requires the isolated Node image and locked mounts in test.yml.
import assert from 'node:assert/strict';
import childProcess, { execFileSync } from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { getPriority } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { priorityProbe } from './smoke-pi-web-priority.mjs';
import { createPiWebServices, PI_WEB_PORT } from '../../host/dist/pi-web-services.js';

const installRoot = '/opt/codeflare/pi-web';
const webName = '@jmfederico/pi-web';
const piName = '@earendil-works/pi-coding-agent';
const toolsRoot = '/opt/codeflare/npm-tools';
const webPackage = join(installRoot, 'node_modules', webName);
const piPackage = join(toolsRoot, 'node_modules', piName);
const bundled = join(webPackage, 'dist/pi-packages');
const read = (path) => readFileSync(path, 'utf8');
const json = (path) => JSON.parse(read(path));
const children = () => read(`/proc/self/task/${process.pid}/children`).trim().split(/\s+/).filter(Boolean).map(Number);

function listeners() {
  // A successful loopback request would also pass for an unsafe wildcard bind.
  // This private network namespace has no other TCP listeners (including sessiond).
  return ['tcp', 'tcp6'].flatMap((table) => read(`/proc/net/${table}`).trim().split('\n').slice(1).flatMap((row) => {
    const [, local, , state] = row.trim().split(/\s+/);
    return state === '0A' ? [local] : [];
  }));
}

async function connectToDaemon(path) {
  const socket = createConnection({ path, signal: AbortSignal.timeout(3000) });
  try { await once(socket, 'connect'); }
  finally { socket.destroy(); }
}

const { version: piWebVersion } = json(join(webPackage, 'package.json'));
const { version: piVersion, bin } = json(join(piPackage, 'package.json'));
assert.equal(piWebVersion, json(join(installRoot, 'package.json')).dependencies[webName]);
assert.equal(piVersion, json(join(toolsRoot, 'package.json')).dependencies[piName]);
assert.equal(realpathSync('/usr/local/bin/pi'), join(piPackage, bin.pi), 'CLI must link to this managed SDK');

const home = mkdtempSync('/tmp/pi-web-services-');
// Qualify the actual prepared loader in a fresh process, not just the files on disk.
await test('managed Web reuses the selected CLI package’s bundled SDK', () => {
  execFileSync(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { loadPiSdk } from '${webPackage}/dist/piRuntime.js';
    const sdk = await loadPiSdk();
    const bundled = await import('${piPackage}/dist/bundle/index.js');
    assert.ok(sdk === bundled, 'Web must use the same SDK identity as the selected bundle');
    assert.deepEqual(Object.keys(sdk), Object.keys(await import('${piPackage}/dist/index.js')));
    assert.equal(sdk.getPackageDir(), '${piPackage}');
  `], { cwd: home, env: { HOME: home, PI_OFFLINE: '1', CODEFLARE_PI_WEB_DAEMON: '1', PI_WEB_PI_PACKAGE_DIR: piPackage } });
});
const priority = priorityProbe(home);
process.env.HOME = home;
const cwd = join(home, 'workspace');
const runtimeDir = join(home, 'run/pi-web');
const daemonSocket = join(runtimeDir, 'daemon.sock');
const agentDir = join(home, '.pi/agent');
// Same source basename, unrelated user package. Dismissal must not match by basename or wipe user packages.
const localWorkflows = join(home, 'custom/workflows');
const managedAdapter = join(toolsRoot, 'node_modules/pi-mcp-adapter');
const bundledMcpManager = join(bundled, 'mcp-manager');
let restored = false;
const options = { runtimeDir, cwd, profileRestored: () => restored };
let services = createPiWebServices(options);

async function verifyColdHealthRecovery({ omitDaemonMarker = false, exhaustBudget = false, normalCutoff = false } = {}) {
  const spawn = childProcess.spawn;
  const info = console.info;
  const fetch = globalThis.fetch;
  const now = Date.now;
  const timeout = AbortSignal.timeout;
  const deadline = new AbortController();
  let firstProbeAt;
  let probes = 0;
  let coldProbe = false;
  let recoveredHealth = false;
  let abortedByDeadline = false;
  const records = [];
  const prefix = '[pi-web] service boot timing ';
  try {
    if (exhaustBudget) AbortSignal.timeout = ms => ms === 60_000 ? deadline.signal : timeout(ms);
    globalThis.fetch = async (url, init) => {
      if (String(url) !== `http://127.0.0.1:${PI_WEB_PORT}/api/sessiond/health`) return fetch(url, init);
      firstProbeAt ??= now();
      if (normalCutoff) {
        return { ok: true, json: async () => {
          if (++probes > 1) return { ok: true };
          // Observe the unhealthy result just before the cutoff; the next poll is after it.
          let tick = firstProbeAt + 29_950;
          Date.now = () => { const time = tick; tick = firstProbeAt + 30_050; return time; };
          return { ok: false };
        } };
      }
      if (exhaustBudget) {
        const reason = new DOMException('Fixture cold deadline', 'TimeoutError');
        const aborted = once(init.signal, 'abort', { signal: timeout(1000) });
        setImmediate(() => {
          Date.now = () => now() + 61_000;
          deadline.abort(reason);
        });
        await aborted;
        abortedByDeadline = init.signal.reason === reason;
        init.signal.throwIfAborted();
      }
      const response = await fetch(url, init);
      if (response.ok && (await response.clone().json()).ok) {
        if (!coldProbe) {
          // Both children are listening. Return a transient 502 beyond the old cutoff.
          coldProbe = true;
          const offset = Math.max(0, firstProbeAt + 31_000 - now());
          Date.now = () => now() + offset;
          await response.body?.cancel();
          return Response.json({ error: 'Session daemon unavailable' }, { status: 502 });
        }
        recoveredHealth = true;
      }
      return response;
    };
    if (omitDaemonMarker) {
      childProcess.spawn = (command, args, options) => spawn(command, args,
        args?.at(-1) === join(webPackage, 'dist/bin/pi-web-sessiond.sh') && Array.isArray(options?.stdio)
          ? { ...options, stdio: [options.stdio[0], 'ignore', options.stdio[2]] } : options);
      syncBuiltinESMExports();
    }
    console.info = (...args) => {
      if (typeof args[0] === 'string' && args[0].startsWith(prefix)) records.push(JSON.parse(args[0].slice(prefix.length)));
      info(...args);
    };
    if (exhaustBudget || normalCutoff) {
      await assert.rejects(services.start(), /Stock pi-web startup did not settle/);
      if (normalCutoff) assert.equal(probes, 1, 'no second ordinary health probe after the cutoff');
      else assert.ok(abortedByDeadline, 'the cold deadline must abort the pending health probe');
      assert.deepEqual(children(), [], 'an expired boot must reap both processes');
      return;
    }
    await services.start();
    assert.ok(recoveredHealth, 'startup must obtain real health after the late 502 before resolving');
    assert.equal(records.length, 1);
    const { sessiondListenMs, gatewayListenMs, readyMs, firstHealth, lastHealth } = records[0];
    assert.ok(firstHealth && firstHealth.outcome !== 'healthy', 'keep the first failed health result');
    assert.equal(lastHealth?.outcome, 'healthy', 'keep the final healthy result');
    if (omitDaemonMarker) assert.equal(sessiondListenMs, null);
    else assert.ok(Number.isSafeInteger(sessiondListenMs) && sessiondListenMs > 0 && sessiondListenMs <= readyMs);
    assert.ok(Number.isSafeInteger(gatewayListenMs) && gatewayListenMs > 0 && gatewayListenMs <= readyMs);
  } finally {
    AbortSignal.timeout = timeout;
    Date.now = now;
    globalThis.fetch = fetch;
    console.info = info;
    childProcess.spawn = spawn;
    syncBuiltinESMExports();
  }
}

async function checkReady({ checkStartup = false, preexistingManager = false, adapterRegistration = managedAdapter } = {}) {
  assert.ok(services.running());
  // REQ-AGENT-361 AC1: the first cold boot exercises both stock launchers.
  const pids = children();
  assert.equal(pids.length, 2);
  for (const pid of pids) {
    assert.equal(getPriority(pid), priority.expected);
    if (checkStartup) priority.verify(pid);
  }
  assert.deepEqual(listeners(), [`0100007F:${PI_WEB_PORT.toString(16).toUpperCase().padStart(4, '0')}`], 'only the loopback web/API may listen on TCP');
  assert.ok(statSync(daemonSocket).isSocket(), 'sessiond must bind the private runtime socket');
  await connectToDaemon(daemonSocket);
  const health = await services.request('/api/sessiond/health');
  assert.equal(health.ok, true);
  assert.equal(health.activeSessions, 0, 'startup must not open an agent session');
  assert.equal(health.version.available, true);
  assert.equal(health.version.piVersion, piVersion, 'the actual daemon must load the managed Pi SDK');

  const { effectiveConfig, enforcedSettings } = await services.request('/api/config');
  assert.equal(effectiveConfig.installationName, 'Codeflare');
  assert.deepEqual(effectiveConfig.defaultTheme, { themeId: 'codeflare-chrome:graphite', auto: false },
    'the stock gateway must advertise Codeflare as the browser default');
  assert.equal(enforcedSettings?.['/defaultTheme'], undefined, 'the default must not lock user theme choices');

  const themeStartup = await services.request('/api/theme-bootstrap');
  const codeflareTheme = themeStartup.catalog.themes.find(({ id }) => id === 'codeflare-chrome:graphite');
  assert.equal(codeflareTheme?.name, 'Codeflare', 'the stock theme picker must receive the Codeflare label');
  assert.ok(codeflareTheme && themeStartup.stylesheets.some(({ url, cssText }) =>
    cssText.includes('JetBrains Mono') && codeflareTheme.stylesheets.some(sheet => sheet.url === url)),
    'stock browser bootstrap must deliver the Codeflare palette');
  const initial = await fetch(`http://127.0.0.1:${PI_WEB_PORT}/`);
  const html = await initial.text();
  const startup = html.match(/<style id="pi-web-startup-theme">([^<]*)<\/style>/)?.[1];
  assert.match(startup ?? '', /--pi-startup-background:#181818/i, 'Chat must start dark before any plugin loads');
  const savedTheme = await services.request('/api/theme?themeId=themes%3Agraphite&auto=false');
  assert.ok(savedTheme.catalog.themes.some(({ id }) => id === 'themes:graphite'),
    'the stock gateway must still serve a browser-selected alternative');

  const { plugins } = await services.request('/pi-web-plugins/manifest.json');
  const chrome = plugins.find(({ id }) => id === 'codeflare-chrome');
  assert.ok(chrome, 'stock browser manifest advertises the Codeflare presentation plugin');
  const browserModule = await fetch(new URL(chrome.module, `http://127.0.0.1:${PI_WEB_PORT}`));
  assert.equal(browserModule.status, 200, 'stock gateway serves the browser plugin module');
  const footerSheet = await fetch(new URL('./footer.css', browserModule.url));
  assert.equal(footerSheet.status, 200, 'stock gateway serves the plugin stylesheet');
  const ids = plugins.map(({ id }) => id);
  assert.ok(ids.includes('files') && ids.includes('pi-web.terminal'), 'retain stock Files and required Terminal');
  assert.ok(!ids.includes('git') && !ids.includes('workflows'), 'stock browser manifest must not advertise Git or Workflows');
  for (const id of ['info', 'updates', 'mcp-manager', 'workspace-tasks', 'relays', 'relays-beta']) {
    assert.ok(!ids.includes(id), `stock browser manifest must not load disabled panel: ${id}`);
  }

  const { packages } = await services.request('/api/pi-packages');
  const sources = packages.filter(({ scope }) => scope === 'user').map(({ source }) => source).sort();
  assert.ok(!sources.includes(join(bundled, 'workflows')), 'dismiss the exact bundled Workflows source');
  assert.equal(sources.includes(bundledMcpManager), preexistingManager,
    'do not add a competing MCP client to a managed profile or remove a preexisting registration');
  for (const source of [adapterRegistration, localWorkflows, ...['relays', 'session-naming'].map((name) => join(bundled, name))]) {
    assert.ok(sources.includes(source), `preserve unrelated registration: ${source}`);
  }
  return sources;
}

async function closeAndCheckReaping() {
  const pids = children();
  assert.equal(pids.length, 2, 'a single stock web/API + sessiond pair should own the private endpoints');
  await Promise.all([services.close(), services.close()]);
  await services.close();
  assert.equal(services.running(), false);
  assert.deepEqual(listeners(), [], 'close must release the web/API listener');
  await assert.rejects(connectToDaemon(daemonSocket), (error) => error.code === 'ENOENT' || error.code === 'ECONNREFUSED');
  for (const pid of pids) assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' }, `child ${pid} must be reaped, not left as a zombie`);
  assert.deepEqual(children(), []);
}

async function verifyPackageListFailureDiagnostic(shutdownOverlaps = false) {
  services = createPiWebServices(options);
  const originalFetch = globalThis.fetch;
  const originalWarn = console.warn;
  const originalInfo = console.info;
  const diagnostics = [];
  const timings = [];
  let pids = [];
  let childrenAtWarning;
  let closing;
  globalThis.fetch = async (url, ...args) => {
    if (String(url) !== `http://127.0.0.1:${PI_WEB_PORT}/api/pi-packages`) return originalFetch(url, ...args);
    const health = await services.request('/api/sessiond/health');
    assert.equal(health.activeSessions, 0);
    pids = children();
    const body = shutdownOverlaps ? new ReadableStream({
      cancel() { closing = services.close(); },
    }) : 'private fixture body must not be logged';
    return new Response(body, { status: 503 });
  };
  console.warn = (...args) => {
    const line = args.join(' ');
    diagnostics.push(line);
    if (line.startsWith('[pi-web] service boot failed ')) childrenAtWarning = children();
  };
  const prefix = '[pi-web] service boot timing ';
  console.info = (line, ...args) => {
    if (typeof line === 'string' && line.startsWith(prefix)) timings.push(JSON.parse(line.slice(prefix.length)));
    else originalInfo(line, ...args);
  };
  try {
    await assert.rejects(services.start(), /private API returned 503/);
    assert.equal(pids.length, 2);
    if (shutdownOverlaps) {
      assert.ok(closing, 'begin shutdown while handling the independent HTTP failure');
      await closing;
    } else {
      assert.deepEqual(childrenAtWarning, pids, 'report the failure before reaping stock children');
    }
    assert.deepEqual(children(), [], 'failed start must reap both stock children');
    assert.deepEqual(listeners(), [], 'failed start must release the gateway');
    assert.equal(timings.length, 1, 'record one timing summary for the failed boot');
    const timing = timings[0];
    assert.equal(timing.readyMs, null);
    assert.equal(timing.lastHealth.outcome, 'healthy');
    assert.ok(timing.firstHealth.elapsedMs <= timing.lastHealth.elapsedMs);
    assert.ok(Number.isSafeInteger(timing.cleanupMs) && timing.cleanupMs >= 0 && timing.cleanupConfirmed);
  } finally {
    globalThis.fetch = originalFetch;
    console.warn = originalWarn;
    console.info = originalInfo;
    await services.close();
  }
  assert.ok(diagnostics.every(line => !line.includes('private fixture body must not be logged')));
  const records = diagnostics.filter(line => line.startsWith('[pi-web] service boot failed '));
  assert.equal(records.length, 1);
  const { elapsedMs, ...record } = JSON.parse(records[0].slice('[pi-web] service boot failed '.length));
  assert.ok(Number.isFinite(elapsedMs) && elapsedMs >= 0);
  if (shutdownOverlaps) {
    assert.equal(record.operation, 'package-list');
    assert.equal(record.httpStatus, 503);
  } else {
    assert.deepEqual(record, { operation: 'package-list', httpStatus: 503 });
  }
}

async function verifyChildExitDiagnostic() {
  services = createPiWebServices(options);
  const originalFetch = globalThis.fetch;
  const originalWarn = console.warn;
  const diagnostics = [];
  let stoppedDaemon = false;
  globalThis.fetch = async (url, ...args) => {
    const response = await originalFetch(url, ...args);
    if (String(url) !== `http://127.0.0.1:${PI_WEB_PORT}/api/sessiond/health` || !response.ok || stoppedDaemon) return response;
    if (!(await response.clone().json()).ok) return response;
    const daemon = children().find(pid => read(`/proc/${pid}/cmdline`).split('\0').some(arg => arg.endsWith('/server/sessiond.js')));
    assert.ok(daemon, 'find the isolated stock daemon by its entrypoint');
    process.kill(daemon, 'SIGKILL');
    stoppedDaemon = true;
    await response.body?.cancel();
    return Response.json({ ok: false });
  };
  console.warn = (...args) => diagnostics.push(args.join(' '));
  try {
    await assert.rejects(services.start(), /Stock pi-web process exited/);
    assert.ok(stoppedDaemon);
    assert.deepEqual(children(), []);
  } finally {
    globalThis.fetch = originalFetch;
    console.warn = originalWarn;
    await services.close();
  }
  const prefix = '[pi-web] service boot failed ';
  const records = diagnostics.filter(line => line.startsWith(prefix));
  assert.equal(records.length, 1);
  const { elapsedMs, ...record } = JSON.parse(records[0].slice(prefix.length));
  assert.ok(Number.isFinite(elapsedMs) && elapsedMs >= 0);
  const { httpStatus, ...childFailure } = record;
  assert.deepEqual(childFailure, { operation: 'service-health', role: 'sessiond', signal: 'SIGKILL' });
  assert.ok(httpStatus === undefined || (Number.isInteger(httpStatus) && httpStatus >= 100 && httpStatus <= 599));
}

async function verifyPendingBootRequestCancellation(duringBody = false) {
  services = createPiWebServices(options);
  const originalFetch = globalThis.fetch;
  const originalWarn = console.warn;
  const diagnostics = [];
  let cancelled = false;
  const path = duringBody ? '/api/pi-packages' : '/api/sessiond/health';
  const cancelRequest = async (signal) => {
    await services.close();
    cancelled = signal.aborted;
  };
  globalThis.fetch = async (url, init) => {
    if (String(url) !== `http://127.0.0.1:${PI_WEB_PORT}${path}`) return originalFetch(url, init);
    if (duringBody) {
      return new Response(new ReadableStream({
        async pull(controller) {
          await cancelRequest(init.signal);
          controller.error(new DOMException('Fixture body aborted', 'AbortError'));
        },
      }, { highWaterMark: 0 })); // Hold the body until the supervisor reads it.
    }
    await cancelRequest(init.signal);
    init.signal.throwIfAborted();
    throw new TypeError('Fixture connection closed');
  };
  console.warn = (...args) => diagnostics.push(args.join(' '));
  try {
    await assert.rejects(services.start(), /Container is stopping/);
    assert.ok(cancelled, `shutdown must abort the pending ${path} request`);
    assert.deepEqual(children(), []);
    assert.ok(!diagnostics.some(line => line.startsWith('[pi-web] service boot failed ')));
  } finally {
    globalThis.fetch = originalFetch;
    console.warn = originalWarn;
    await services.close();
  }
}

async function verifyIntentionalShutdownIsQuiet() {
  services = createPiWebServices({ ...options, profileRestored: () => false });
  const originalWarn = console.warn;
  const diagnostics = [];
  console.warn = (...args) => diagnostics.push(args.join(' '));
  try {
    const rejected = assert.rejects(services.start(), /startup did not settle/);
    await services.close();
    await rejected;
    assert.deepEqual(children(), []);
    assert.ok(!diagnostics.some(line => line.startsWith('[pi-web] service boot failed ')));
  } finally {
    console.warn = originalWarn;
    await services.close();
  }
}

async function verifyRestoredBundledWorkflows(settingsPath, firstSources) {
  // Restore the bundled registration with a fresh provisioning ledger.
  rmSync(join(runtimeDir, 'data'), { recursive: true, force: true });
  const beforeWorkflowsRestore = json(settingsPath);
  const bundledWorkflows = join(bundled, 'workflows');
  const workflowsManifest = join(bundledWorkflows, 'package.json');
  const shippedWorkflows = read(workflowsManifest);
  writeFileSync(settingsPath, JSON.stringify({ ...beforeWorkflowsRestore,
    packages: [...beforeWorkflowsRestore.packages, bundledWorkflows] }));
  services = createPiWebServices(options);
  await services.start();
  assert.deepEqual(await checkReady(), firstSources, 'dismiss bundled Workflows without changing unrelated registrations');
  assert.deepEqual(json(settingsPath), beforeWorkflowsRestore, 'preserve the rest of the restored settings');
  assert.equal(read(workflowsManifest), shippedWorkflows, 'preserve the shipped Workflows package');
  const { id } = await services.request('/api/sessions', { cwd });
  assert.ok(id);
  const commands = await services.request(`/api/sessions/${encodeURIComponent(id)}/commands?${new URLSearchParams({ cwd })}`);
  assert.ok(!commands.some(({ name }) => name === 'worktree'), 'a real stock Chat session must not offer /worktree');
  await closeAndCheckReaping();
}

// A restored profile can already contain this bundled package before either writer starts.
async function verifyNamingIsolation() {
  const { default: naming } = await import(join(bundled, 'session-naming/extensions/index.js'));
  const previous = process.env.CODEFLARE_PI_WEB_DAEMON;
  const previousPid = process.env.CODEFLARE_PI_TERMINAL_PID;
  try {
    for (const [daemon, terminal] of [[false, true], [true, true], [false, false], [true, false]]) {
      if (terminal) process.env.CODEFLARE_PI_TERMINAL_PID = String(process.pid);
      else delete process.env.CODEFLARE_PI_TERMINAL_PID;
      if (daemon) process.env.CODEFLARE_PI_WEB_DAEMON = '1';
      else delete process.env.CODEFLARE_PI_WEB_DAEMON;
      const handlers = new Map();
      naming({ on: (event, handler) => handlers.set(event, handler) });
      assert.equal(handlers.has('before_agent_start'), daemon && !terminal,
        'REQ-AGENT-274: only the Vibe daemon may subscribe to first prompts for bundled naming');
    }
  } finally {
    if (previous === undefined) delete process.env.CODEFLARE_PI_WEB_DAEMON;
    else process.env.CODEFLARE_PI_WEB_DAEMON = previous;
    if (previousPid === undefined) delete process.env.CODEFLARE_PI_TERMINAL_PID;
    else process.env.CODEFLARE_PI_TERMINAL_PID = previousPid;
  }
}

try {
  for (const dir of [cwd, runtimeDir, agentDir, localWorkflows]) mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(join(localWorkflows, 'package.json'), JSON.stringify({ name: 'smoke-user-workflows', version: '1.0.0' }));
  await verifyNamingIsolation();
  const settingsPath = join(agentDir, 'settings.json');
  // Restored managed profiles can retain exact exclusions of retired non-client extensions.
  const managedExtensions = ['-builtin:mcp', '-extensions/mcp-portal-oauth.ts',
    `-${join(agentDir, 'extensions/hermes-memory-runtime.ts')}`];
  writeFileSync(settingsPath, JSON.stringify({ packages: [localWorkflows, managedAdapter], extensions: managedExtensions }));

  const originalOptions = process.env.NODE_OPTIONS;
  process.env.NODE_OPTIONS = priority.nodeOptions;
  const start = () => services.start().then(() => assert.ok(restored, 'start cannot resolve before profile restore'));
  await Promise.all([start(), start(), (async () => {
    // Span multiple supervisor polling intervals with profile restore still held.
    await delay(600);
    assert.equal(services.running(), false);
    assert.deepEqual(children(), [], 'do not launch stock processes before profile restore');
    assert.deepEqual(listeners(), []);
    assert.equal(existsSync(daemonSocket), false);
    restored = true;
  })()]);
  if (originalOptions === undefined) delete process.env.NODE_OPTIONS;
  else process.env.NODE_OPTIONS = originalOptions;
  const firstSources = await checkReady({ checkStartup: true });
  assert.deepEqual(json(settingsPath).extensions, managedExtensions, 'preserve the restored non-client exclusions');
  await closeAndCheckReaping();

  await verifyRestoredBundledWorkflows(settingsPath, firstSources);

  await verifyPackageListFailureDiagnostic();
  await verifyPackageListFailureDiagnostic(true);
  await verifyChildExitDiagnostic();
  await verifyIntentionalShutdownIsQuiet();
  await verifyPendingBootRequestCancellation();
  await verifyPendingBootRequestCancellation(true);
  services = createPiWebServices(options);
  await verifyColdHealthRecovery({ exhaustBudget: true });
  await services.close();
  services = createPiWebServices(options);
  await verifyColdHealthRecovery({ normalCutoff: true });
  await services.close();
  services = createPiWebServices(options);
  await verifyColdHealthRecovery();
  await closeAndCheckReaping();

  // Model a restored profile with a preexisting registration. The same path
  // can be an explicit user choice, so startup must leave it alone.
  const savedSettings = json(settingsPath);
  const userManager = join(home, 'custom/selected-client');
  mkdirSync(userManager);
  writeFileSync(join(userManager, 'package.json'), JSON.stringify({ name: '@jmfederico/pi-mcp-manager', version: '1.0.0' }));
  // Fresh stock runtime state, as when this profile is restored in a new container.
  rmSync(join(runtimeDir, 'data'), { recursive: true, force: true });
  // REQ-AGENT-274 AC6: restoring a registered beta package must not expose its Relays panel.
  const relayBeta = join(bundled, 'relays-beta');
  writeFileSync(settingsPath, JSON.stringify({ ...savedSettings, packages: [...savedSettings.packages, userManager, relayBeta] }));
  services = createPiWebServices(options);
  await verifyColdHealthRecovery({ omitDaemonMarker: true });
  const restoredSources = await checkReady({ preexistingManager: true });
  assert.ok(restoredSources.includes(relayBeta), 'hide the beta panel without removing the restored registration');
  await closeAndCheckReaping();

  rmSync(join(runtimeDir, 'data'), { recursive: true, force: true });
  writeFileSync(settingsPath, JSON.stringify({ ...savedSettings, packages: savedSettings.packages.map(source =>
    source === managedAdapter ? { source, extensions: [] } : source) }));
  services = createPiWebServices(options);
  await services.start();
  await checkReady({ preexistingManager: true });
  await closeAndCheckReaping();
  // Replay production inventory on a restored profile before stock starts.
  // Do not source the entrypoint: its top-level actions belong to container startup.
  rmSync(join(runtimeDir, 'data'), { recursive: true, force: true });
  writeFileSync(settingsPath, JSON.stringify({ packages: [localWorkflows, bundledMcpManager] }));
  mkdirSync(join(agentDir, 'npm'), { recursive: true });
  symlinkSync(join(toolsRoot, 'node_modules'), join(agentDir, 'npm/node_modules'));
  const entrypoint = readFileSync(new URL('../../entrypoint.sh', import.meta.url), 'utf8');
  const inventoryStart = entrypoint.indexOf('\nconfigure_pi_packages_and_review_inventory() {');
  const inventoryEnd = entrypoint.indexOf('\nwarm_pi_npm_dependencies() {', inventoryStart);
  assert.ok(inventoryStart >= 0 && inventoryEnd > inventoryStart, 'find the production package inventory function');
  let managerFilesPreserved = false;
  await test('preserves bundled MCP Manager files during registration retirement', () => {
    const managerEntries = readdirSync(bundledMcpManager, { recursive: true }).sort();
    const managerFiles = managerEntries.filter(entry => statSync(join(bundledMcpManager, entry)).isFile())
      .map(entry => [entry, readFileSync(join(bundledMcpManager, entry))]);
    assert.ok(managerFiles.length > 0, 'the shipped Manager contains package files');
    execFileSync('bash', ['-e', '-c', `${entrypoint.slice(inventoryStart, inventoryEnd)}\nconfigure_pi_packages_and_review_inventory`], {
      env: { ...process.env, USER_HOME: home, PI_SETTINGS_FILE: settingsPath, SESSION_MODE: 'advanced' },
    });
    assert.deepEqual(readdirSync(bundledMcpManager, { recursive: true }).sort(), managerEntries);
    for (const [entry, bytes] of managerFiles) {
      assert.deepEqual(readFileSync(join(bundledMcpManager, entry)), bytes, `preserve shipped Manager file: ${entry}`);
    }
    managerFilesPreserved = true;
  });
  // node:test reports failures without rejecting the awaited test promise.
  if (!managerFilesPreserved) throw new Error('Bundled MCP Manager file preservation check failed');
  const migration = readFileSync(new URL('../../00-mcp-adapter-config.ts', import.meta.url));
  writeFileSync(join(agentDir, 'extensions/00-mcp-adapter-config.ts'), migration);
  const adapterRegistration = json(settingsPath).packages.find(source => typeof source === 'string' && /^npm:pi-mcp-adapter@/.test(source));
  assert.ok(adapterRegistration, 'the production profile must select the managed adapter');
  const startAndReadNotifications = async () => {
    const { id } = await services.request('/api/sessions', { cwd });
    assert.ok(id, 'stock Chat must open against the production profile');
    const { notifications } = await services.request(`/api/sessions/${encodeURIComponent(id)}/notifications?${new URLSearchParams({ cwd })}`);
    return notifications;
  };
  const nativeConfig = join(agentDir, 'mcp-adapter.json');
  const mcpReceipt = join(home, 'mcp-stdio.jsonl');
  const mcpFixture = fileURLToPath(new URL('../../pi-mcp-extension-server.mjs', import.meta.url));
  writeFileSync(nativeConfig, JSON.stringify({
    mcpServers: { smoke: { command: process.execPath, args: [mcpFixture, mcpReceipt], lifecycle: 'keep-alive' } },
    settings: { deferWithMissingMetadata: false },
  }));
  services = createPiWebServices(options);
  await services.start();
  await checkReady({ adapterRegistration });
  const notifications = await startAndReadNotifications();
  assert.ok(!notifications.some(({ message }) => message.startsWith('MCP config handoff skipped:')),
    'stock Chat must not warn about MCP selection for the managed profile');
  assert.equal(json(nativeConfig).settings.requestTimeoutMs, 360_000,
    'opening stock Chat must prepare the native adapter config');
  // Observe the real stdio handshake and tool catalogue request without a model call.
  const mcpDeadline = Date.now() + 10_000;
  const listedTools = () => existsSync(mcpReceipt) && read(mcpReceipt).includes('"method":"tools/list"');
  while (!listedTools() && Date.now() < mcpDeadline) await delay(50);
  assert.ok(listedTools(), 'the selected adapter must query tools from the synthetic MCP server');
  await closeAndCheckReaping();

  // If inventory reconciliation has not run, the supervisor alone still
  // preserves a preexisting registration and the adapter warns on ambiguity.
  const productionSettings = json(settingsPath);
  writeFileSync(settingsPath, JSON.stringify({ ...productionSettings, packages: [...productionSettings.packages, bundledMcpManager] }));
  rmSync(join(runtimeDir, 'data'), { recursive: true, force: true });
  const unpreparedConfig = json(nativeConfig);
  delete unpreparedConfig.settings.requestTimeoutMs;
  const beforeConfig = JSON.stringify(unpreparedConfig);
  writeFileSync(nativeConfig, beforeConfig);
  services = createPiWebServices(options);
  await services.start();
  await checkReady({ preexistingManager: true, adapterRegistration });
  const ambiguousNotifications = await startAndReadNotifications();
  assert.ok(ambiguousNotifications.some(({ message, severity }) => severity === 'warning'
    && message.startsWith('MCP config handoff skipped: client selection is ambiguous or unknown')),
    'a preexisting competing Manager must still warn in an actual stock Chat session');
  assert.equal(read(nativeConfig), beforeConfig, 'ambiguous selection must preserve the managed adapter config');
  await closeAndCheckReaping();
  console.log(JSON.stringify({ result: 'PI_WEB_SERVICES_SMOKE_OK', piWebVersion, piVersion }));
} finally {
  await services.close();
  rmSync(home, { recursive: true, force: true });
}
