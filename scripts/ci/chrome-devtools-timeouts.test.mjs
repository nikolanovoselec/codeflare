import assert from 'node:assert/strict';
import { channel } from 'node:diagnostics_channel';
import { appendFileSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { prepareChromeTimeouts } from '../patch-chrome-devtools-timeouts.mjs';

// CI supplies the exact locked SDK tree and a test-only Chromium executable.
// No package resolution, browser download, Cloudflare request or server is needed.
test('REQ-BROWSER-009 AC3: the real Chrome SDK applies six-minute page and remote protocol defaults', { timeout: 60_000 }, async t => {
  assert.ok(process.env.CHROME_SDK_ROOT, 'CI must supply the locked Chrome SDK tree');
  assert.ok(process.env.CI_CHROMIUM_EXECUTABLE, 'CI must supply its Chromium executable');
  const root = mkdtempSync(resolve(tmpdir(), 'chrome-sdk-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(process.env.CHROME_SDK_ROOT, root, { recursive: true });

  // Fail before writing the page if the second artifact has drifted, even
  // when the package version and the replacement site still match.
  const src = resolve(root, 'out/Default/gen/src');
  const pagePath = resolve(src, 'McpPage.js');
  const managerPath = resolve(src, 'BrowserManager.js');
  const originalPage = readFileSync(pagePath);
  const originalManager = readFileSync(managerPath);
  appendFileSync(managerPath, '\n');
  assert.throws(() => prepareChromeTimeouts(root), /Unreviewed Chrome SDK bytes: BrowserManager/);
  assert.deepEqual(readFileSync(pagePath), originalPage);
  writeFileSync(managerPath, originalManager);

  // Repeat preparation only on the exact reviewed output.
  prepareChromeTimeouts(root);
  prepareChromeTimeouts(root);
  const preparedPage = readFileSync(pagePath);
  appendFileSync(pagePath, '\n');
  assert.throws(() => prepareChromeTimeouts(root), /Unreviewed Chrome SDK bytes: McpPage/);
  writeFileSync(pagePath, preparedPage);

  const load = file => import(pathToFileURL(resolve(src, file)).href);
  const { McpPage } = await load('McpPage.js');
  const { ServerConfig } = await load('config/ServerConfig.js');
  const { loadBrowser } = await load('third_party/index.js');
  const { puppeteer, Locator } = await loadBrowser();
  const browser = await puppeteer.launch({
    executablePath: process.env.CI_CHROMIUM_EXECUTABLE,
    headless: true,
    // Disposable CI-only blank page: no credentials, user profile or remote navigation.
    // This does not alter the operational Browser Run browser's sandbox policy.
    args: ['--no-sandbox'],
    timeout: 30_000,
  });
  let wrapper;
  let manager;
  try {
    const config = ServerConfig.create({
      cliArgs: { wsEndpoint: browser.wsEndpoint(), wsHeaders: { Authorization: 'Bearer fixture-only' } },
      fileArgs: {},
    });
    const page = await browser.newPage();
    wrapper = new McpPage(page.target(), 1, {
      config,
      locatorClass: Locator,
      // Omit navigationTimeout: observe the SDK default, not a test override.
    });
    await wrapper.init();
    wrapper.updateTimeouts();
    assert.deepEqual([page.getDefaultTimeout(), page.getDefaultNavigationTimeout()], [360_000, 360_000]);

    // Page selection/emulation reapplies these defaults, not a one-off mutation.
    page.setDefaultTimeout(1);
    page.setDefaultNavigationTimeout(2);
    wrapper.updateTimeouts();
    assert.deepEqual([page.getDefaultTimeout(), page.getDefaultNavigationTimeout()], [360_000, 360_000]);

    // Attach through the actual SDK's public remote-browser boundary. A public
    // CDP evaluation that never resolves observes Puppeteer's default deadline;
    // only the platform clock is accelerated, not the CDP implementation.
    const { BrowserManager } = await load('BrowserManager.js');
    manager = new BrowserManager(config);
    // A real connection should still carry the header in its options, but
    // connection diagnostics must never disclose its value.
    const { saveLogsToFile, flushLogs } = await load('utils/logger.js');
    const logPath = resolve(root, 'connect.log');
    const log = saveLogsToFile(logPath);
    // A longer CDP budget must not reopen an expired handshake window.
    // Observe the actual outgoing HTTP upgrade, not the SDK's option object.
    const requests = channel('http.client.request.start');
    const authenticatedUpgrades = [];
    const observe = ({ request }) => {
      if (request.getHeader('upgrade') === 'websocket') {
        authenticatedUpgrades.push(request.getHeader('authorization') === 'Bearer fixture-only');
      }
    };
    requests.subscribe(observe);
    let remote;
    try {
      await assert.rejects(manager.ensureBrowser(performance.now() - 1), error => {
        assert.match(error.cause?.message ?? '', /timed out before starting the WebSocket handshake/);
        return true;
      });
      assert.deepEqual(authenticatedUpgrades, []);
      remote = await manager.ensureBrowser();
      assert.deepEqual(authenticatedUpgrades, [true]);
    } finally {
      requests.unsubscribe(observe);
      await flushLogs(log);
    }
    const diagnostics = readFileSync(logPath, 'utf8');
    assert.match(diagnostics, /Authorization/);
    assert.doesNotMatch(diagnostics, /fixture-only/);
    const [remotePage] = await remote.pages();
    const cdp = await remotePage.createCDPSession();
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let settled = false;
    const outcome = cdp.send('Runtime.evaluate', { expression: 'new Promise(() => {})', awaitPromise: true })
      .then(() => { settled = true; return undefined; }, error => { settled = true; return error; });
    t.mock.timers.tick(359999);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(settled, false, 'remote CDP must not retain the upstream three-minute deadline');
    t.mock.timers.tick(1);
    const error = await outcome;
    assert.match(error?.message ?? '', /Runtime\.evaluate timed out/);
    t.mock.timers.reset();
    await cdp.detach();
  } finally {
    t.mock.timers.reset();
    try { await manager?.close(); await wrapper?.dispose(); }
    finally { await browser.close(); }
  }
});
