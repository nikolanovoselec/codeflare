// CI-only browser coverage of the pinned renderer; no real session or model.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { Script } from 'node:vm';
import { build, transform } from 'esbuild';
import { client, chromePlugin, FixtureTimeout, reportQualification, startStockFixture } from './smoke-pi-web-startup.mjs';
import { patchQuestionnaireTimeout } from '../patch-rpiv-question-timeout.mjs';

const qualifying = process.argv[2] === '--qualify';
const completed = [];
const appHtml = await readFile(new URL('index.html', client), 'utf8');
const importMap = appHtml.match(/<script type="importmap">[\s\S]*?<\/script>/)?.[0];
assert.ok(importMap, 'the pinned stock client declares its ICU import map');
const moduleManifest = new URL('../server/installedBrowserModules.js', client);
const { installedBrowserModules } = await import(moduleManifest.href);
const stockRequire = createRequire(moduleManifest);
const { resolve: resolveImport } = stockRequire('import-meta-resolve');
const browserModules = new Map(installedBrowserModules.map(({ path, entry, parent }) => [
  path, new URL(resolveImport(entry, parent ? resolveImport(parent, moduleManifest.href) : moduleManifest.href)),
]));
// Exercise the same single-request Codeflare plugin as the deployed image.
const chromeBundle = await build({ entryPoints: [fileURLToPath(new URL('index.js', chromePlugin))],
  bundle: true, format: 'esm', write: false });
const css = await readFile(new URL('footer.css', chromePlugin), 'utf8');
const palette = await readFile(new URL('graphite.css', chromePlugin), 'utf8');
const workspaceCss = await Promise.all(['layout', 'header', 'animations', 'floating-terminal-buttons', 'pi-web-chat', 'tiled-terminal-container', 'dashboard', 'dashboard-card', 'storage-browser', 'storage-panel'].map(file =>
  readFile(new URL(`../../web-ui/src/styles/${file}.css`, import.meta.url), 'utf8')));
const bootStyle = (await readFile(new URL('../../web-ui/index.html', import.meta.url), 'utf8'))
  .match(/<style id="boot-style">([\s\S]*?)<\/style>/)?.[1];
assert.ok(bootStyle, 'first-paint loader styles');
const dashboardCss = await Promise.all(['design-tokens', 'workspace-overlay', 'typography', 'icon-button', 'stat-cards', 'session-switcher', 'session-stat-card', 'session-dropdown', 'create-session-dialog', 'github-panel',
  'operator-dropdown', 'session-limit-popup', 'session-context-menu', 'downloads-disabled-popup', 'terminal-tabs', 'tiling-overlay', 'settings-panel'].map(file =>
  readFile(new URL(`../../web-ui/src/styles/${file}.css`, import.meta.url), 'utf8')));
dashboardCss.push(await readFile(new URL('../../web-ui/src/components/admin/AnalyticsFilters.css', import.meta.url), 'utf8'));
// Exercise the real fitter in Chromium without depending on Node's TS loader.
const { code: tipLayoutScript } = await transform(await readFile(new URL('../../web-ui/src/lib/tip-layout.ts', import.meta.url), 'utf8'), {
  loader: 'ts', format: 'iife', globalName: 'tipLayout',
});
const { code: presentationScript } = await transform(await readFile(new URL('../../web-ui/src/lib/session-presentation.ts', import.meta.url), 'utf8'), {
  loader: 'ts', format: 'iife', globalName: 'presentation',
});
// Mirror index.css without importing the app shell into the stock renderer.
const appBaseCss = (await readFile(new URL('../../web-ui/src/index.css', import.meta.url), 'utf8')).replace(/^@import .*;$/gm, '');
const dashboardReset = ':where(.dashboard, .dashboard *) { box-sizing:border-box; margin:0; padding:0; font-family:inherit; scrollbar-width:thin;'
  + 'transition:none !important } :where(.dashboard *:not([data-workspace-mode], [data-workspace-mode] *)) { animation:none !important }'
  + ':where(.session-dropdown *) { box-sizing:border-box } :where(.dashboard button) { font-size:inherit; border:none; background:none; color:inherit } :where(.dashboard) button:disabled { opacity:0.5 }';
// Use the same actionable cells for layout measurements and real pointer events.
const dashboardRows = {
  latest: '<div class="stat-card__metric"><a href="#repo" class="stat-card__metric-label dashboard-github-card__repo"><svg width="12" height="12"></svg><span>Example</span></a>'
    + '<button class="stat-card__metric-value dashboard-github-card__age">20m ago</button></div>',
  repo: '<div class="github-repo-row"><svg class="github-repo-icon" width="16" height="16"></svg>'
    + '<a class="github-repo-name" href="#repo" aria-label="octocat/example"><bdi dir="ltr">example</bdi></a>'
    + '<button class="github-repo-clone-btn" aria-label="Clone octocat/example"><span>public</span><span aria-hidden="true">|</span><span class="github-repo-size">0 B</span></button></div>',
  folder: '<div class="storage-item storage-item--folder"><svg class="storage-item-icon" width="16" height="16"></svg>'
    + '<span class="storage-item-folder-meta">~/Projects</span>'
    + '<span class="storage-folder-totals"><span>3</span><span aria-hidden="true">|</span><span class="storage-item-size">1 MB</span></span></div>',
  file: '<div class="storage-item storage-item--file"><svg class="storage-item-icon" width="16" height="16"></svg>'
    + '<span class="storage-item-name">example.txt</span><span class="storage-item-details"><span class="storage-item-modified">4w ago</span>'
    + '<span aria-hidden="true">|</span><span class="storage-item-size">2 KB</span></span></div>',
};
const assets = await readdir(new URL('assets/', client));
const mains = assets.filter(name => /^main-[\w-]+\.js$/.test(name));
assert.equal(mains.length, 1, 'expected one pinned stock client entry');

// Use the pinned extension plus the real patched daemon store so the browser
// sees the same title, presentation metadata, options and ISO deadline as Vibe.
const { PendingExtensionDialogStore } = await import(new URL('../server/sessions/pendingExtensionDialogStore.js', client));
const questionnaireStore = new PendingExtensionDialogStore();
const reviewConsentTitle = 'Review completion is missing for codeflare-inference-mesh:dependabot/github_actions/develop/github/codeql-action/init-4.39.4.\nReason: no saved completion.';
const reviewConsentChoices = [['Mark review complete', 'Launch review'], ['Launch review']];

async function loadDialogService() {
  const previousSdk = process.env.PI_WEB_PI_PACKAGE_DIR;
  const { PiSessionService } = await (async () => {
    process.env.PI_WEB_PI_PACKAGE_DIR = fileURLToPath(new URL('../../preseed/agents/pi/node_modules/@earendil-works/pi-coding-agent/', import.meta.url));
    try {
      return await import(new URL('../server/sessions/piSessionService.js', client));
    } finally {
      if (previousSdk === undefined) delete process.env.PI_WEB_PI_PACKAGE_DIR;
      else process.env.PI_WEB_PI_PACKAGE_DIR = previousSdk;
    }
  })();
  const { ExtensionDialogWaiters } = await import(new URL('../server/sessions/extensionDialogWaiters.js', client));
  return (events, extensionDialogsTimeoutMs) => Object.assign(Object.create(PiSessionService.prototype), {
    extensionDialogsTimeoutMs,
    pendingExtensionDialogStore: new PendingExtensionDialogStore(),
    dialogWaiters: new ExtensionDialogWaiters(),
    events: { publish: (id, event) => events.push({ id, event }) },
    publishStatus() {},
    publishStatusForSessionId() {},
  });
}
const createDialogService = await loadDialogService();
async function verifyReviewConsentExpiry() {
  const sessionId = 'review-consent-fixture';
  for (const options of reviewConsentChoices) {
    const events = [];
    const service = createDialogService(events, 20);
    let expiries = 0;
    const request = { kind: 'select', title: reviewConsentTitle, options };
    const session = { sessionId, isStreaming: true };
    const opts = { onCodeflareReviewTimeout: () => { expiries++; } };
    const answer = await service.openExtensionDialog(session, request, opts);
    assert.equal(answer, undefined);
    assert.equal(expiries, 1);
    assert.deepEqual(service.pendingExtensionDialogStore.pendingDialogs(sessionId), []);
    assert.deepEqual(events[1], { id: sessionId, event: {
      type: 'dialog.closed', dialogId: events[0]?.event.dialog.dialogId, reason: 'timeout',
    } });
    assert.equal(events.length, 2);
    const cancelled = createDialogService([], 60_000);
    Object.assign(cancelled, { assertWritable() {}, sessionForStatusOrDialogClose: () => session, statusFromSession() {} });
    const pending = cancelled.openExtensionDialog(session, request, opts);
    const [dialog] = cancelled.pendingExtensionDialogStore.pendingDialogs(sessionId);
    await cancelled.cancelDialog({}, dialog.dialogId);
    assert.equal(await pending, undefined);
    assert.equal(expiries, 1, 'explicit Cancel is not a timeout');
    const controller = new AbortController();
    const aborted = cancelled.openExtensionDialog(session, request, { ...opts, signal: controller.signal });
    controller.abort();
    assert.equal(await aborted, undefined);
    assert.equal(expiries, 1, 'abort is not a timeout');
  }
}
await verifyReviewConsentExpiry();
const questionnaireSession = 'questionnaire-fixture';
const firstLabel = 'Weiter — jetzt (recommended)';
const previewText = 'Authored [preview] (Recommended) stays.';
const localizedSuffix = 'Gib deine Antwort ein:';
const multiInstruction = 'Gib die Nummern ein.';
async function produceQuestionnaireDialogs() {
  const directory = await mkdtemp(join(tmpdir(), 'pi-web-questionnaire-producer-'));
  const previous = process.env.CODEFLARE_PI_WEB_DAEMON;
  try {
    await cp(new URL('../../preseed/agents/pi/node_modules/@juicesharp/rpiv-ask-user-question/', import.meta.url), directory, { recursive: true });
    patchQuestionnaireTimeout(directory);
    // Substitute translations, not the producer or its locale bridge.
    const translations = join(directory, 'node_modules/@juicesharp/rpiv-i18n');
    await mkdir(translations, { recursive: true });
    await writeFile(join(translations, 'package.json'), '{"main":"index.mjs"}');
    await writeFile(join(translations, 'index.mjs'), 'const translations = ' + JSON.stringify({
      'rpc.custom_answer_title': localizedSuffix,
      'rpc.multi_instructions': multiInstruction,
      'sentinel.other': 'Eigene Antwort',
    }) + '; export const scope = () => (key, fallback) => translations[key] ?? fallback;');
    const { runRpcQuestionnaire } = await import(pathToFileURL(join(directory, 'rpc-fallback.ts')).href);
    const { withQuestionnaireDeadline } = await import(pathToFileURL(join(directory, 'codeflare-question-timeout.mjs')).href);
    const question = { question: '[Draft] Wähle einen Namen.', options: [
      { label: firstLabel, description: 'Keep [draft] (private).', preview: previewText },
      { label: 'Anders', description: 'Try another name.\n\nUse a short name.' },
    ] };
    const dialogs = {};
    const open = (id, kind, title, fields, { timeout }) => (dialogs[id] = questionnaireStore.open({
      sessionId: questionnaireSession, kind, title, ...fields, timeoutMs: timeout, runScoped: true,
    }));
    process.env.CODEFLARE_PI_WEB_DAEMON = '1';
    const run = (question, ui) => withQuestionnaireDeadline({ questions: [question] }, undefined, async deadline => ({
      details: await runRpcQuestionnaire(deadline.dialogs(ui), { questions: [question] }),
    }));
    const { details } = await run({ ...question, header: 'Name' }, {
      select: (title, options, timeout) => open('select', 'select', title, { options }, timeout).options[0],
    });
    assert.equal(details.answers[0].answer, firstLabel);
    assert.equal(details.answers[0].preview, previewText);
    const input = id => (title, placeholder, timeout) => {
      open(id, 'input', title, { placeholder }, timeout);
      return id === 'multi' ? '1' : 'custom';
    };
    await run(question, { select: (_title, options) => options.at(-1), input: input('custom') });
    assert.ok(dialogs.custom.title.endsWith(localizedSuffix));
    const multi = await run({ ...question, multiSelect: true }, { input: input('multi') });
    assert.ok(dialogs.multi.title.endsWith(multiInstruction));
    assert.deepEqual(multi.details.answers[0].selected, [firstLabel]);
    const session = { sessionId: questionnaireSession, isStreaming: true };
    const closed = {};
    const startNative = (service, opts) => ({
      select: (title, options, timeout) => service.openExtensionDialog(session, { kind: 'select', title, options }, opts ?? timeout),
    });
    const explicit = [];
    const explicitService = createDialogService(explicit, 60_000);
    Object.assign(explicitService, { assertWritable() {}, sessionForStatusOrDialogClose: () => session, statusFromSession() {} });
    const cancelled = run(question, startNative(explicitService));
    assert.equal(explicit[0]?.event.type, 'dialog.opened');
    const receipt = await explicitService.cancelDialog({}, explicit[0].event.dialog.dialogId);
    assert.equal((await cancelled).details.cancelled, true);
    assert.equal(receipt.outcome.codeflareBrowserCancelled, true);
    assert.equal(explicit[1].event.codeflareBrowserCancelled, true);
    closed.explicit = explicit.map(row => row.event);

    const nativeTimeout = [];
    await run(question, startNative(createDialogService(nativeTimeout, 20), { timeout: 20 }));
    assert.equal(nativeTimeout[1].event.reason, 'timeout');
    closed.timeout = nativeTimeout.map(row => row.event);

    const expired = [];
    let fireDeadline;
    const setTimer = globalThis.setTimeout;
    let deadlineResult;
    try {
      globalThis.setTimeout = (callback, ms, ...args) => {
        if (ms === 300_000 && !fireDeadline) fireDeadline = callback;
        return setTimer(callback, ms, ...args);
      };
      deadlineResult = run(question, startNative(createDialogService(expired, 300_000)));
    } finally { globalThis.setTimeout = setTimer; }
    assert.ok(fireDeadline);
    assert.equal(expired[0]?.event.type, 'dialog.opened');
    fireDeadline();
    const automatic = (await deadlineResult).details;
    assert.equal(automatic.automatic, true);
    assert.equal(automatic.answers[0].answer, firstLabel);
    assert.equal(expired[1].event.reason, 'cancelled');
    assert.equal(expired[1].event.codeflareBrowserCancelled, undefined);
    closed.deadline = expired.map(row => row.event);
    dialogs.closed = closed;
    return dialogs;
  } finally {
    if (previous === undefined) delete process.env.CODEFLARE_PI_WEB_DAEMON;
    else process.env.CODEFLARE_PI_WEB_DAEMON = previous;
    await rm(directory, { recursive: true, force: true });
  }
}
const questionnaireDialogs = await produceQuestionnaireDialogs();

const compactCloneFixture = '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">' +
  '<style>:root{--header-height:48px;--color-border-default:#3f3f46}' + workspaceCss.join('\n') + '</style>' +
  '<div class="layout"><div class="layout-workspace layout-workspace--framed layout-workspace--chat" data-chat-compact style="--chat-compact-height:200px"><header class="header">Codeflare</header>' +
  '<div class="repository-restore-anchor repository-restore-anchor--chat"><section class="repository-restore-notices"><div class="repository-restore-notice"><div>Cloning repository…<br>Pi #1<br>octocat/hello</div><button type="button">Dismiss</button></div></section></div>' +
  '<div class="layout-middle"><iframe class="pi-web-chat__frame" title="Pi Chat"></iframe></div></div></div>';

function checkShortCloneClearance(doc, width, height, keyboardInset = 0) {
  const header = doc.querySelector('header').getBoundingClientRect();
  const clone = doc.querySelector('.repository-restore-notice').getBoundingClientRect();
  const frame = doc.querySelector('.pi-web-chat__frame').getBoundingClientRect();
  if (clone.top - header.bottom !== 8 || clone.bottom >= frame.top || frame.height !== 200 || frame.bottom > height - keyboardInset) {
    throw Error(width + '×' + height + ' (keyboard inset ' + keyboardInset + '): clone notice must clear compact Chat without shrinking it when it fits; ' +
      JSON.stringify({ headerBottom: header.bottom, cloneTop: clone.top, cloneBottom: clone.bottom,
        chatTop: frame.top, chatHeight: frame.height, chatBottom: frame.bottom }));
  }
}

const fixture = `<!doctype html><title>Pi Web SYSTEM rows</title>${importMap}<body>
<script type="module">
let result, scenario = 'stock client startup';
const checks = [];
function checkpoint(name) {
  scenario = name;
  navigator.sendBeacon('/fixture-step/' + encodeURIComponent(name));
}
async function exercise(name, run) {
  checkpoint(name);
  await run();
  checks.push(name);
}
async function verifyRows() {
  await import('/assets/${mains[0]}');
  const originalPath = location.href;
  history.replaceState(null, '', '/api/pi-web/readiness-fixture/');
  const shell = document.body.appendChild(document.createElement('div')).attachShadow({ mode: 'open' });
  const chat = shell.appendChild(document.createElement('chat-view'));
  chat.historyReady = false;
  await chat.updateComplete;
  if (chat.historyReady) throw Error('Unloaded history must not signal readiness');
  let notified = false;
  document.addEventListener('codeflare-transcript-readiness', () => { notified = true; }, { once: true });
  chat.historyReady = true;
  await chat.updateComplete;
  if (!notified) throw Error('The document must hear when the stock transcript becomes ready');
  if (!chat.historyReady) throw Error('Ready empty history must notify the embedding layout');
  notified = false;
  document.addEventListener('codeflare-transcript-readiness', () => { notified = true; }, { once: true });
  chat.sessionId = 'ready-empty-reopen';
  await chat.updateComplete;
  if (!notified) throw Error('A retained empty Chat must signal readiness on session change');
  history.replaceState(null, '', originalPath);
  const line = (role, type, text) => ({ role, parts: [{ type, text }] });
  const messages = [line('user', 'text', 'fixture user'), line('assistant', 'text', 'fixture reply'),
    line('system', 'text', 'fixture saved SYSTEM'), line('system', 'thinking', 'fixture grouped SYSTEM')];
  chat.messages = messages;
  chat.messageTotal = messages.length;
  await chat.updateComplete;
  const root = chat.shadowRoot;
  const group = root.querySelector('details');
  if (!group.open) {
    group.open = true;
    group.dispatchEvent(new Event('toggle'));
    await chat.updateComplete;
  }
  const check = (selector, display) => {
    const rows = [...root.querySelectorAll(selector)];
    if (!rows.length || rows.some(row => (getComputedStyle(row).display !== 'none') !== display)) {
      throw Error(selector + ': expected visible=' + display);
    }
  };
  check('article.msg.system', true);
  check('section.group-msg.system', true);
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(${JSON.stringify(css).replaceAll('<', '\\u003c')});
  root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
  check('article.msg.system', false);
  check('section.group-msg.system', false);
  check('article.msg.user', true);
  check('article.msg.assistant', true);
  checkpoint('user message reveal');
  await verifyUserMessageDoesNotFlashSource();
  async function verifyUserMessageDoesNotFlashSource() {
    const view = document.body.appendChild(document.createElement('chat-view'));
    const user = line('user', 'text', 'Here is the file\\n\\n@.pi-web/attachments/example.png');
    view.messages = [user];
    view.messageTotal = 1;
    const bubble = () => view.shadowRoot.querySelector('article.msg.user');
    const text = () => bubble()?.querySelector('formatted-text');
    try {
      await view.updateComplete;
      const untilMarkdown = async () => {
        for (let i = 0; i < 20; i++) {
          if (text().shadowRoot?.querySelectorAll('.enhanced-content p').length === 2) return;
          await new Promise(requestAnimationFrame);
        }
        throw Error('The stock user message never rendered both paragraphs');
      };
      await untilMarkdown();
      const before = bubble().getBoundingClientRect();
      const paragraphTop = () => text().shadowRoot.querySelector('.enhanced-content p + p')?.getBoundingClientRect().top;
      const baseline = paragraphTop();
      // A persisted snapshot assigns the optimistic message its entry ID while
      // appending the tool activity. Inspect the first update, not just the settled DOM.
      view.messages = [{ ...user, entryId: 'persisted-user' },
        { entryId: 'next-tool', role: 'assistant', parts: [{ type: 'toolCall', toolName: 'read', summary: 'example.png' }] }];
      view.messageTotal = 2;
      await view.updateComplete;
      await text().updateComplete;
      const after = bubble().getBoundingClientRect();
      if (!view.shadowRoot.querySelector('.event-group') || Math.abs(after.height - before.height) > 1
          || !Number.isFinite(paragraphTop()) || Math.abs(paragraphTop() - baseline) > 1) {
        throw Error('The saved user message must keep its paragraph layout when tool activity arrives');
      }
    } finally { view.remove(); }
  }
  const theme = new CSSStyleSheet();
  theme.replaceSync(${JSON.stringify(palette).replaceAll('<', '\\u003c')});
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, theme];
  root.adoptedStyleSheets = [...root.adoptedStyleSheets, theme];
  function verifyInitialChatFont() {
    const initialFont = getComputedStyle(document.documentElement).getPropertyValue('--pi-font');
    if (!initialFont.includes('JetBrains Mono')) throw Error('Codeflare base font must apply before Chat plugin activation');
  }
  verifyInitialChatFont();
  const surface = document.body.appendChild(document.createElement('div'));
  surface.style.backgroundColor = 'var(--pi-bg)';
  if (getComputedStyle(surface).backgroundColor !== 'rgba(24, 24, 24, 0.2)') throw Error('Graphite base must be 80% transparent');
  const beginning = root.querySelector('.history-boundary:not(:has(> .history-load-button))');
  if (!beginning || !(parseFloat(getComputedStyle(beginning).paddingBlockStart) > 0)) {
    throw Error('Session beginning needs top padding');
  }
  if (getComputedStyle(root.querySelector('article.msg.user')).borderRightWidth !== '4px'
      || getComputedStyle(root.querySelector('article.msg.assistant')).borderLeftWidth !== '4px') {
    throw Error('Standalone Pi Web must retain its original speaker edges');
  }
  chat.setAttribute('data-codeflare-embedded-vibe', '');
  document.documentElement.setAttribute('data-codeflare-vibe-events', '');
  const { historyBackfill, observeUserRowSpacing, observeHistoryPosition, changeEventsVisibility } = await import('/pi-web-plugins/codeflare-chrome/index.js');
  for (const width of [390, 800]) await exercise('reader-' + width, () => verifyReadingPosition(width));
  for (const width of [390, 800]) await exercise('live-' + width, () => verifyLiveHistory(width));
  async function verifyLiveHistory(width) {
    const view = document.createElement('chat-view');
    view.style.cssText = 'width:' + width + 'px;height:420px;min-height:0';
    view.setAttribute('data-codeflare-embedded-vibe', '');
    view.behaviors = { ...view.behaviors, rememberPosition: false, automaticHistory: false };
    view.sessionId = 'live-history';
    view.messageStart = 400;
    view.hasMore = true;
    view.historyReady = true;
    view.status = { isStreaming: true };
    const frame = () => new Promise(requestAnimationFrame);
    const probe = ' [inert](javascript:void%200)';
    const reply = line('assistant', 'text', 'First paragraph.' + probe + '\\n\\n**Still formatted.**');
    const rows = Array.from({ length: 20 }, (_, i) => ({ ...line('user', 'text', 'Prompt ' + i), entryId: 'p' + i }));
    const tool = { role: 'tool', parts: [{ type: 'toolExecution', toolName: 'read', toolCallId: 'live-read', status: 'running' }] };
    const image = { role: 'tool', parts: [{ type: 'image', mimeType: 'image/gif', data: 'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7' }] };
    history.replaceState(null, '', '/api/pi-web/live-history/');
    document.documentElement.setAttribute('data-codeflare-events-hidden', '');
    view.messages = [...rows, reply];
    document.body.append(view);
    let stop, spacing;
    try {
      await view.updateComplete;
      const root = view.shadowRoot;
      root.adoptedStyleSheets = [...root.adoptedStyleSheets, theme, sheet];
      stop = observeHistoryPosition(root);
      spacing = observeUserRowSpacing(root);
      const chat = root.querySelector('.chat');
      view.scrollIntoView();
      view.jumpToEnd();
      const formatted = () => root.querySelector('article.msg.assistant formatted-text')?.shadowRoot?.querySelector('p + p strong')?.checkVisibility();
      const safeReply = (label, expected) => {
        const body = root.querySelector('article.msg.assistant formatted-text')?.shadowRoot;
        if (!body?.querySelector('p')?.textContent.includes(expected) || [...body.querySelectorAll('a[href]')].some(a => a.protocol === 'javascript:')) {
          throw Error('Unsafe or missing reply on ' + label);
        }
      };
      await Promise.resolve();
      safeReply('initial render', 'First paragraph.');
      for (let i = 0; i < 60 && !formatted(); i++) await frame();
      safeReply('initial formatting', 'First paragraph.');
      if (!formatted()) throw Error('Expected formatted reply before tool activity');
      let paused, thumb;
      const prompt = i => [...chat.querySelectorAll('article.msg.user')].find(row => row.querySelector('formatted-text')?.text === 'Prompt ' + i);
      const offset = () => prompt(10).getBoundingClientRect().top;
      const stable = label => {
        const drift = paused === undefined ? chat.scrollHeight - chat.scrollTop - chat.clientHeight : offset() - paused;
        if (Math.abs(drift) > 1 || view.followingLive !== (paused === undefined)) throw Error(width + ': ' + label + ' drift ' + drift);
        if ([...chat.querySelectorAll('details.event-group, article.msg.system')].some(row => row.checkVisibility())) throw Error('Hidden activity escaped during ' + label);
        if (chat.querySelector('article.tool-image-output')) throw Error('Hidden tool media mounted during ' + label);
        if (thumb && (!thumb.isConnected || !thumb.checkVisibility())) throw Error('Shared thumbnail disappeared during ' + label);
        if ([...chat.querySelectorAll('article.msg.assistant formatted-text')].some(part =>
          part.shadowRoot?.querySelector('.pending-source:not([hidden])')?.textContent.includes('**'))) {
          throw Error('Markdown source appeared during ' + label);
        }
      };
      const update = async (label, next, expected) => {
        await frame(); // Live events are drained inside rAF, not before it.
        view.messages = next;
        await view.updateComplete;
        await Promise.resolve();
        if (expected) safeReply(label + ' first render', expected);
        stable(label + ' first render');
        await frame();
        if (expected) safeReply(label + ' next frame', expected);
        stable(label + ' next frame');
      };
      const saved = { ...line('assistant', 'text', reply.parts[0].text + ' Final words.'), entryId: 'saved' };
      await update('save', [...rows, saved, tool], 'First paragraph.');
      if (!formatted() || !root.querySelector('article.msg.assistant formatted-text').shadowRoot.querySelector('p + p')?.textContent.endsWith('Final words.')) {
        throw Error('Saving a reply flashed unformatted Markdown or lost the final words');
      }
      const corrected = { ...line('assistant', 'text', 'Revised.' + probe + '\\n\\n**Same entry.**'), entryId: 'saved' };
      await update('same-key correction', [...rows, corrected, tool], 'Revised.');
      if (!formatted()) throw Error('Same-key correction must paint formatted text');
      // The declared image dimensions only take effect when the nested
      // presentation mounts. A tiny GIF alone never exceeds the 44px floor.
      for (const [w, h] of [[1080, 620], [620, 980]]) {
        const canvas = document.createElement('canvas');
        canvas.width = w; canvas.height = h;
        const photo = { type: 'image', mimeType: 'image/png', width: w, height: h, data: canvas.toDataURL().split(',')[1] };
        const previous = view.messages;
        await update('uploaded picture ' + w, [...previous, { role: 'user', parts: [photo] }]);
        const picture = chat.querySelector('article.msg.user pi-web-transcript-image');
        if (!(picture?.offsetHeight > 44)) throw Error('Upload did not expand beyond the placeholder');
        await update('back to reply', previous);
        await frame();
        view.messageStart--;
        view.messages = [{ role: 'user', parts: [photo] }, ...previous];
        await view.updateComplete;
        await Promise.resolve();
        stable('earlier picture before paint ' + w);
        await frame();
        stable('earlier picture ' + w);
        view.messageStart++;
        await update('return to original page', previous);
      }
      // A late questionnaire classification changes the gaps on either side
      // without resizing a single row. Check both directions before more output.
      await update('questionnaire neighbour', [...view.messages, line('user', 'text', 'Next prompt')]);
      const part = root.querySelector('article.msg.assistant formatted-text');
      for (const on of [true, false]) {
        part.classList.toggle('codeflare-questionnaire', on);
        await frame();
        stable('late questionnaire spacing');
      }
      await update('image', [...view.messages.slice(0, -1), image]);
      const events = show => changeEventsVisibility(root, () => document.documentElement.toggleAttribute('data-codeflare-events-hidden', !show));
      events(true);
      await view.updateComplete;
      const live = chat.querySelector('details.event-group.live');
      if (!live?.open || !live.querySelector('article.tool-image-output pi-web-transcript-image')?.checkVisibility()) {
        throw Error('Opening Live events must reveal the inspection image with the tool');
      }
      const imageElement = thumb => thumb.shadowRoot.querySelector('pi-web-image-presentation').shadowRoot.querySelector('img');
      await frame();
      const liveImage = imageElement(live.querySelector('pi-web-transcript-image'));
      await liveImage.decode();
      view.messages = [...view.messages.slice(0, -1), { ...image, entryId: 'live-inspection' }];
      await view.updateComplete;
      await frame();
      if (!live.open || !liveImage.isConnected || !liveImage.checkVisibility() || !liveImage.naturalWidth) {
        throw Error('Saving a live inspection replaced its decoded image at ' + width);
      }
      events(false);
      await view.updateComplete;
      await frame();
      stable('hiding Live events');
      // A deliberately shared image is a conversation part, not a tool result.
      await update('shared image', [...view.messages, { role: 'assistant', parts: image.parts }]);
      thumb = root.querySelector('article.msg.assistant pi-web-transcript-image');
      if (!thumb?.checkVisibility()) throw Error('Missing first thumbnail');
      const thumbnail = thumb.shadowRoot.querySelector('pi-web-image-presentation').shadowRoot.querySelector('img');
      await thumbnail.decode();
      // The record cursor moves by 100. Folding calls into their results can
      // yield fewer rows; splitting assistant parts can also yield more.
      const earlier = async (count, projected, absorbFirst = false, simultaneous = []) => {
        view.loadingMore = true;
        await view.updateComplete;
        await frame();
        stable('loading');
        const page = Array.from({ length: projected }, (_, i) => ({
          ...(i > 0 && i <= count ? { role: 'tool', parts: [...tool.parts, ...image.parts] } : line('assistant', 'thinking', 'Earlier event')),
          entryId: 'earlier-' + view.messageStart + '-' + i,
        }));
        // A text-only result at the page boundary may fold into an older
        // call, so the first old record need not survive the projection.
        if (!absorbFirst) page[0] = { ...tool, entryId: 'boundary-' + view.messageStart };
        view.loadingMore = false;
        view.messageStart -= 100;
        view.hasMore = view.messageStart > 0;
        view.messages = [...page, ...view.messages.slice(absorbFirst ? 1 : 0), ...simultaneous];
        await view.updateComplete;
        await Promise.resolve();
        stable('image prepend');
        await frame();
        stable('image prepend paint');
        if (!thumbnail.isConnected || !thumbnail.naturalWidth) throw Error('Prepending restarted the live image');
      };
      await update('live Markdown', [...view.messages, line('assistant', 'text', '**Live reply** [Report](https://example.test/report.pdf)')]);
      const report = () => [...chat.querySelectorAll('article.msg.assistant formatted-text')].some(part =>
        part.shadowRoot?.querySelector('a[href="https://example.test/report.pdf"]')?.checkVisibility());
      if (!report()) throw Error('Shared file link missing while Events are hidden');
      const arrivals = async (count, projected, absorbFirst = false) => {
        await update('pending tool', [...view.messages, tool]);
        await earlier(count, projected);
        await update('history before result', [...view.messages, image]);
        await update('next pending tool', [...view.messages, tool]);
        await earlier(absorbFirst ? 4 : 1, 99, absorbFirst, [image]);
      };
      await arrivals(1, 100, true);
      // No new host render or window resize when a nested image changes size.
      for (const height of ['164px', '']) {
        thumb.style.minHeight = height;
        await frame(); await frame();
        stable('late thumbnail layout');
      }
      for (const reading of [false, true]) {
        if (reading) {
          chat.dispatchEvent(new WheelEvent('wheel', { deltaY: -120 }));
          chat.scrollTop += offset() - chat.getBoundingClientRect().top + 8;
          await frame();
          paused = offset();
          if (paused > chat.getBoundingClientRect().top || chat.scrollHeight - chat.scrollTop <= chat.clientHeight) throw Error('Expected a paused reader inside the transcript');
          await arrivals(3, 102);
          // Shrink past the old scroll limit without moving the text under the reader.
          const oversized = chat.scrollHeight + 100;
          for (const height of [oversized + 'px', '']) {
            prompt(4).style.minHeight = height;
            await frame(); await frame();
            stable('late layout crossing the old scroll limit');
          }
          for (const height of ['120px', '']) {
            prompt(4).style.minHeight = height;
            await frame(); await frame();
            stable('late layout above the reader');
          }
        }
        for (let i = 0; i < 3; i++) {
          await update('tool', [...structuredClone(view.messages), tool, line('system', 'text', 'Hidden notice')]);
          await update('text', [...view.messages, line('assistant', 'text', 'Streaming line ' + i)]);
          await update('image group', [...view.messages, image, image]);
        }
      }
      view.jumpToEnd();
      paused = undefined;
      await update('resume', [...view.messages, line('assistant', 'text', 'Latest reply')]);
      if (!report()) throw Error('Prepends removed the shared file link');

      // Extend the first open gallery and then prepend another tool to its
      // group. Both operations must retain the decoded inspection image.
      events(true);
      view.sessionId = 'inspections-' + width;
      view.messageStart = 3;
      view.hasMore = true;
      view.messages = [image, reply];
      await view.updateComplete;
      const group = chat.querySelector('details.event-group');
      const setOpen = async (details, open) => {
        if (details.open === open) return;
        details.open = open;
        details.dispatchEvent(new Event('toggle'));
        await view.updateComplete;
      };
      await setOpen(group, true);
      await frame();
      const decoded = imageElement(group.querySelector('pi-web-transcript-image'));
      await decoded.decode();
      view.messages = [{ ...image, entryId: 'boundary-' + width }, reply];
      await view.updateComplete;
      await frame();
      if (!group.open || !decoded.isConnected || !decoded.checkVisibility()) {
        throw Error('Saving the open inspection before paging lost its thumbnail at ' + width);
      }
      const olderRows = [{ ...image, entryId: 'older-image' }, { ...image, entryId: 'first-image' }, { ...tool, entryId: 'older-tool' }];
      let imageCount = 1;
      for (const older of olderRows) {
        if (older.parts[0].type === 'image') imageCount++;
        view.loadingMore = true;
        await view.updateComplete;
        view.messageStart--;
        view.hasMore = view.messageStart > 0;
        view.messages = [older, ...view.messages];
        view.loadingMore = false;
        await view.updateComplete;
        await frame();
        const images = group.querySelectorAll('pi-web-transcript-image');
        if (!group.open || !decoded.isConnected || !decoded.checkVisibility() || !decoded.naturalWidth
            || images.length !== imageCount
            || imageElement(images[images.length - 1]) !== decoded) {
          throw Error('A contiguous prepend remounted or displaced the open inspection image at ' + width);
        }
        const sources = group.querySelector('.image-output-sources');
        if (older === olderRows[0]) await setOpen(sources, true);
        if (!sources.open || sources.querySelectorAll('.image-output-source').length !== images.length) {
          throw Error('Prepending to an open gallery lost its Sources');
        }
      }
      // Remount from saved history, not the current view's temporary slots.
      const reopen = async () => {
        const { sessionId, messages } = view;
        view.sessionId = 'other-' + width;
        view.messages = [reply];
        await view.updateComplete;
        view.sessionId = sessionId;
        view.messages = structuredClone(messages);
        await view.updateComplete;
        await frame();
        return chat.querySelector('details.event-group');
      };
      const restored = await reopen();
      if (!restored.open || !restored.querySelector('.image-output-sources')?.open
          || restored.querySelectorAll('.image-output-source').length !== imageCount) {
        throw Error('Returning to saved history lost expanded Events or Sources at ' + width);
      }
      await setOpen(restored.querySelector('.image-output-sources'), false);
      await setOpen(restored, false);
      const closed = await reopen();
      if (closed.open) throw Error('Returning to saved history reopened collapsed Events');
      await setOpen(closed, true);
      if (closed.querySelector('.image-output-sources').open) throw Error('Returning to saved history reopened collapsed Sources');

      // On return only the latest page is available. The same saved IDs
      // in a different session must not inherit either disclosure choice.
      const latest = [{ ...image, entryId: 'live-first' }, { ...image, entryId: 'live-second' }];
      const full = [olderRows[0], ...latest];
      const livePage = async (session, messages, start = Math.max(0, full.length - messages.length)) => {
        view.sessionId = session;
        view.messageStart = start;
        view.hasMore = view.messageStart > 0;
        view.messages = structuredClone(messages);
        await view.updateComplete;
        return chat.querySelector('details.event-group.live');
      };
      const checkLive = (liveGroup, open, sourcesOpen) => {
        if (liveGroup.open !== open || (!open && liveGroup.querySelector('pi-web-transcript-image'))) {
          throw Error('Wrong Live events visibility for ' + view.sessionId + ' at start ' + view.messageStart);
        }
        if (open && liveGroup.querySelector('.image-output-sources')?.open !== sourcesOpen) {
          throw Error('Wrong Sources choice for ' + view.sessionId + ' at start ' + view.messageStart);
        }
      };
      // A hidden background notice between two batches used to leave two
      // adjacent bars and reopen a collapsed Live Events disclosure.
      const batch = 'activity-' + width;
      const before = { ...tool, entryId: 'before' };
      const after = { ...tool, entryId: 'after', parts: [{ ...tool.parts[0], toolCallId: 'second' }] };
      const notice = line('system', 'text', 'Invisible notification');
      const first = await livePage(batch, [before], 0);
      await setOpen(first, false);
      const hidden = line('system', 'thinking', 'Grouped SYSTEM');
      const activity = [before, hidden, notice, hidden, notice, after, hidden];
      for (const page of [[before, notice], activity]) {
        const live = await livePage(batch, page, 0);
        if (live !== first || live.open || chat.querySelectorAll('details.event-group').length !== 1) {
          throw Error('Hidden notice split or reopened Live Events at ' + width);
        }
      }
      const checkTools = async group => {
        await setOpen(group, false);
        const count = group.querySelector('summary > span:last-child').textContent.trim();
        if (count !== '2 tool') throw Error('Wrong activity count: ' + count);
        await setOpen(group, true);
        const tools = [...group.querySelectorAll('.group-msg.tool')];
        const ids = tools.map(row => row.querySelector('tool-execution-view').execution.toolCallId);
        if (tools.some(row => !row.checkVisibility()) || ids.join(',') !== 'live-read,second') {
          throw Error('Hidden SYSTEM changed expanded tool order at ' + width);
        }
      };
      await checkTools(first);
      await livePage('replay-' + width, [...activity, reply, { ...tool, entryId: 'third' }], 0);
      const savedGroups = chat.querySelectorAll('details.event-group');
      if (savedGroups.length !== 2 || savedGroups[0].classList.contains('live') || !savedGroups[1].classList.contains('live')) {
        throw Error('Saved Events must merge across notices but stop at a visible reply');
      }
      await checkTools(savedGroups[0]);

      // The first pending inspection may disappear on session return.
      // Its saved result can arrive directly, without replaying that slot.
      const pendingSession = 'first-pending-' + width;
      const savedTool = { ...tool, entryId: 'saved-read' };
      await setOpen(await livePage(pendingSession, [savedTool], 1), false);
      checkLive(await livePage(pendingSession, [savedTool, image], 1), false);
      checkLive(await livePage(pendingSession, [olderRows[2], savedTool, image], 0), false);
      await livePage('away-' + width, [savedTool], 0);
      checkLive(await livePage(pendingSession, [savedTool], 1), false);
      checkLive(await livePage(pendingSession, [savedTool, latest[0]], 1), false);
      await livePage('away-' + width, [savedTool], 0);
      checkLive(await livePage(pendingSession, [latest[0]], 2), false);

      // Older activity may arrive before the first inspection or alongside it.
      for (const order of ['history-first', 'combined-pending', 'combined-saved']) {
        const session = order + '-' + width;
        await setOpen(await livePage(session, [savedTool], 1), false);
        const page = [olderRows[2], savedTool];
        if (order === 'history-first') checkLive(await livePage(session, page, 0), false);
        if (order !== 'combined-saved') checkLive(await livePage(session, [...page, image], 0), false);
        checkLive(await livePage(session, [...page, latest[0]], 0), false);
        await livePage('away-' + width, [savedTool], 0);
        checkLive(await livePage(session, [latest[0]], 2), false);
      }

      for (const remember of [false, true]) {
        const session = 'live-' + remember + '-' + width;
        const other = 'other-' + session;
        view.behaviors = { ...view.behaviors, rememberDisclosures: remember };
        const pair = await livePage(session, [image, image]);
        await setOpen(pair.querySelector('.image-output-sources'), true);
        await setOpen(pair, false);
        checkLive(await livePage(session, latest), false);
        const paged = await livePage(session, full);
        checkLive(paged, false);
        await setOpen(paged, true);
        checkLive(paged, true, true);
        await setOpen(paged, false);

        checkLive(await livePage(other, full), true, false);
        const returned = await livePage(session, latest);
        checkLive(returned, !remember, false);
        if (!remember) {
          checkLive(await livePage(session, full), true, false);
          view.behaviors = { ...view.behaviors, rememberDisclosures: true };
          checkLive(await livePage(other, full), true, false);
          checkLive(await livePage(session, latest), true, false);
          checkLive(await livePage(session, full), true, false);
          continue;
        }
        await frame();
        checkLive(returned, false);
        await setOpen(returned, true);
        checkLive(returned, true, true);
        await setOpen(returned, false);
        checkLive(await livePage(session, full), false);
        // A pending output is not part of the saved page on return.
        checkLive(await livePage(session, [...full, image]), false);
        checkLive(await livePage(other, full), true, false);
        const reloaded = await livePage(session, full);
        checkLive(reloaded, false);
        await setOpen(reloaded, true);
        checkLive(reloaded, true, true);
        await setOpen(reloaded.querySelector('.image-output-sources'), false);
        checkLive(await livePage(other, latest), true, false);
        checkLive(await livePage(session, latest), true, false);
        checkLive(await livePage(session, full), true, false);
      }
    } finally {
      stop?.(); spacing?.(); view.remove();
      document.documentElement.removeAttribute('data-codeflare-events-hidden');
      history.replaceState(null, '', originalPath);
    }
  }
  async function verifyReadingPosition(width) {
    const view = document.createElement('chat-view');
    view.style.cssText = 'width:' + width + 'px;height:420px;--codeflare-ui-scale:' + (width === 390 ? 1.25 : 1);
    view.behaviors = { ...chat.behaviors, rememberPosition: false };
    view.sessionId = 'reading-position';
    view.historyReady = view.hasMore = true;
    // A raw page may project to fewer rows when records fold together.
    view.messageStart = width === 390 ? 4 : 300;
    // Live and imported transcripts can contain rows without persisted IDs.
    const identity = id => width === 390 ? { entryId: 'message-' + id } : {};
    const text = id => ({ ...line('user', 'text', 'Reading landmark ' + id), ...identity(id) });
    const event = id => ({ ...line('assistant', 'thinking', 'Earlier activity'), ...identity('event-' + id) });
    view.messages = [...Array.from({ length: 10 }, (_, i) => text(i)), event(0), ...Array.from({ length: 24 }, (_, i) => text(i + 10))];
    view.messageTotal = view.messageEnd = view.messageStart + view.messages.length;
    const frame = () => new Promise(requestAnimationFrame);
    document.documentElement.setAttribute('data-codeflare-events-hidden', '');
    document.body.append(view);
    let stop, stopSpacing;
    try {
      await view.updateComplete;
      const transcript = view.shadowRoot;
      transcript.adoptedStyleSheets = [...transcript.adoptedStyleSheets, theme, sheet];
      stop = observeHistoryPosition(transcript);
      stopSpacing = observeUserRowSpacing(transcript);
      const scroller = transcript.querySelector('.chat');
      const gap = () => scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop;
      const events = show => changeEventsVisibility(transcript, () => document.documentElement.toggleAttribute('data-codeflare-events-hidden', !show));
      const offset = () => {
        const part = [...scroller.querySelectorAll('article formatted-text')].find(el => el.text === 'Reading landmark 15');
        return part.shadowRoot.querySelector('.formatted').getBoundingClientRect().top - scroller.getBoundingClientRect().top;
      };
      await frame(); await frame();
      view.jumpToEnd();
      events(true);
      if (!scroller.querySelector('details.event-group')?.offsetHeight || Math.abs(gap()) > 1) throw Error('Showing Events lost the live tail');
      events(false);
      scroller.dispatchEvent(new WheelEvent('wheel', { deltaY: -120 }));
      scroller.scrollTop += offset() - 70;
      await frame(); await frame();
      const initial = offset(); // Before loading starts, not just before the response.
      if (initial < 0 || initial > 150 || view.followingLive) throw Error('Expected to be reading above the tail');
      const stable = async (phase, expected = initial) => {
        for (let i = 0; i < 2; i++) {
          await frame();
          const actual = offset();
          if (Math.abs(actual - expected) > 1) throw Error(width + ': ' + phase + ' moved the reader ' + (actual - expected) + 'px');
        }
      };
      events(true); await stable('show Events');
      events(false); await stable('hide Events');
      for (const page of [[], [event(1)], [text(99)], [text(100), text(101)]]) {
        view.loadingMore = true;
        await view.updateComplete;
        await stable('loading');
        view.loadingMore = false;
        if (page.length) {
          view.messageStart -= width === 390 ? page.length : 100;
          view.hasMore = view.messageStart > 0;
          if (page[0].role === 'assistant') {
            // Live projection rebuilds wrappers but retains text parts. A
            // simultaneous reply must not count as another prepended row.
            const retained = view.messages.map(message => ({ ...message, parts: [...message.parts] }));
            view.messages = [...page, ...retained, line('assistant', 'text', 'Current reply')];
          } else {
            // New wrappers and new parts need not share identity, even when
            // another live row arrives with the earlier page.
            const late = width === 800 && page.length === 1 ? [line('assistant', 'text', 'Late reply')] : [];
            view.messages = [...page, ...structuredClone(view.messages), ...late];
          }
        }
        await view.updateComplete;
        if (!view.hasMore) {
          scroller.dispatchEvent(new WheelEvent('wheel', { deltaY: -30 }));
          scroller.scrollTop -= 30;
        }
        await stable('stalled, hidden-only or final page', initial + (view.hasMore ? 0 : 30));
      }
      // Closing the keyboard can shorten the scroll range past a paused
      // reader. Reopening must recover just that lost distance, not follow.
      const resize = async height => { view.style.height = height + 'px'; await frame(); await frame(); };
      // Notify the native flow of the gesture so its pending layout correction
      // cannot replace our reading position with the preceding page anchor.
      scroller.dispatchEvent(new WheelEvent('wheel', { deltaY: 400 }));
      scroller.scrollTop = scroller.scrollHeight - scroller.clientHeight - 136;
      await frame(); await frame();
      if (Math.abs(gap() - 136) > 1 || view.followingLive) throw Error('Expected to be reading 136px above the live edge');
      const reading = scroller.scrollTop;
      await resize(730);
      if (Math.abs(gap()) > 1 || view.followingLive) throw Error('Expected a clamped, paused reader');
      await resize(420);
      if (Math.abs(scroller.scrollTop - reading) > 1 || view.followingLive) throw Error('Keyboard reopen lost the reader');
      await resize(730);
      scroller.dispatchEvent(new WheelEvent('wheel', { deltaY: -40 }));
      scroller.scrollTop -= 40;
      await frame(); await frame();
      const moved = scroller.scrollTop;
      await resize(420);
      if (Math.abs(scroller.scrollTop - moved) > 1) throw Error('Keyboard reopen undid scrolling');
      view.jumpToEnd();
      for (let i = 0; i < 4; i++) {
        await resize(730); await resize(420);
        if (Math.abs(gap()) > 1 || !view.followingLive) throw Error('Keyboard resize lost deliberate live follow: ' + gap());
      }
    } finally {
      stop?.(); stopSpacing?.(); view.remove();
      document.documentElement.removeAttribute('data-codeflare-events-hidden');
    }
  }
  await exercise('interrupted', verifyInterruptedHistory);
  async function verifyInterruptedHistory() {
    const view = document.createElement('chat-view');
    const text = i => line('user', 'text', 'Paused row ' + i);
    view.style.cssText = 'height:500px;min-height:0;width:390px';
    view.behaviors = { ...view.behaviors, rememberPosition: false, automaticHistory: true };
    view.sessionId = 'interrupted-history';
    view.historyReady = view.hasMore = true;
    view.messageStart = 400;
    view.messageEnd = view.messageTotal = 450;
    view.messages = Array.from({ length: 50 }, (_, i) => text(i));
    const settle = async () => { for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame); };
    document.documentElement.setAttribute('data-codeflare-events-hidden', '');
    document.body.append(view);
    let stop, fill;
    try {
      await view.updateComplete;
      const root = view.shadowRoot;
      root.adoptedStyleSheets = [...root.adoptedStyleSheets, theme, sheet];
      const chat = root.querySelector('.chat');
      stop = observeHistoryPosition(root);
      await settle();
      view.jumpToEnd();
      await settle();
      chat.dispatchEvent(new WheelEvent('wheel', { deltaY: -130 }));
      chat.scrollTop -= 130;
      await settle();
      const offset = () => {
        const row = [...chat.querySelectorAll('formatted-text')].find(el => el.text === 'Paused row 46');
        return row.getBoundingClientRect().top - chat.getBoundingClientRect().top;
      };
      const initial = offset();
      view.loadingMore = true;
      await settle();
      view.style.height = '820px';
      await settle();
      view.style.display = 'none';
      await settle();
      view.messageStart -= 100;
      view.messages = [...Array.from({ length: 5 }, (_, i) => text(200 + i)), ...view.messages, text(500)];
      view.loadingMore = false;
      await settle();
      view.style.display = '';
      view.style.height = '500px';
      await settle();
      if (view.followingLive || Math.abs(offset() - initial) > 1) throw Error('A hidden prepend lost the paused reader');

      // Native paging can finish without progress before the next fill frame.
      document.documentElement.removeAttribute('data-codeflare-events-hidden');
      let requests = 0;
      view.onLoadMore = async () => {
        requests++;
        view.loadingMore = true;
        await view.updateComplete;
        view.loadingMore = false;
      };
      fill = historyBackfill(root);
      chat.dispatchEvent(new WheelEvent('wheel', { deltaY: -3000 }));
      chat.scrollTop = 5;
      await settle();
      if (requests !== 1) throw Error('Expected one native request');
      changeEventsVisibility(root, () => document.documentElement.setAttribute('data-codeflare-events-hidden', ''));
      fill(); await view.updateComplete; fill(); await settle();
      if (requests !== 1) throw Error('Hiding Events retried the stalled native request');
      root.querySelector('.history-load-button').click();
      await settle();
      if (requests !== 2) throw Error('Manual retry must remain available');
    } finally {
      fill?.dispose(); stop?.(); view.remove();
      document.documentElement.removeAttribute('data-codeflare-events-hidden');
    }
  }
  for (const width of [390, 480]) {
    await exercise('hidden-' + width, () => verifyHandsOffHistory(width, true));
    await exercise('mixed-' + width, () => verifyHandsOffHistory(width, false));
  }
  async function verifyHandsOffHistory(width, hiddenOnly) {
    const view = document.createElement('chat-view');
    view.style.cssText = 'height:730px;width:' + width + 'px;--codeflare-ui-scale:1';
    view.behaviors = { ...view.behaviors, rememberPosition: false, automaticHistory: false };
    view.sessionId = 'hands-off';
    view.historyReady = view.hasMore = true;
    const text = i => ({ ...line(i % 2 ? 'user' : 'assistant', 'text', 'Stationary marker ' + i), entryId: 'text-' + i });
    view.messages = Array.from({ length: 80 }, (_, i) => text(i));
    view.messageStart = 1400;
    view.messageEnd = view.messageTotal = 1480;
    const cursors = [];
    view.onLoadMore = () => { cursors.push(view.messageStart); view.loadingMore = true; };
    document.documentElement.setAttribute('data-codeflare-events-hidden', '');
    document.body.append(view);
    let stop, spacing, frame, fill, enabled = false;
    try {
      await view.updateComplete;
      const root = view.shadowRoot;
      root.adoptedStyleSheets = [...root.adoptedStyleSheets, theme, sheet];
      const scroller = root.querySelector('.chat');
      const offset = () => {
        const part = [...root.querySelectorAll('formatted-text')].find(el => el.text === 'Stationary marker 31');
        return part.shadowRoot.querySelector('.formatted').getBoundingClientRect().top - scroller.getBoundingClientRect().top;
      };
      stop = observeHistoryPosition(root);
      fill = historyBackfill(root);
      const schedule = () => {
        if (!enabled || frame !== undefined || cursors.length >= 13) return;
        frame = requestAnimationFrame(() => { frame = undefined; fill(); });
      };
      spacing = observeUserRowSpacing(root, schedule);
      const tick = () => new Promise(requestAnimationFrame);
      for (let i = 0; i < 5; i++) await tick();
      view.jumpToEnd();
      scroller.dispatchEvent(new WheelEvent('wheel', { deltaY: -25 }));
      scroller.scrollTop += offset() - 385;
      for (let i = 0; i < 4; i++) await tick();
      const before = offset();
      if (before < 300 || before > 430 || view.followingLive) throw Error('Expected a visible paused landmark');
      // A paused reader already has a scrollable transcript. Page manually.
      const sample = async () => {
        await tick();
        const drift = offset() - before;
        if (view.followingLive || Math.abs(drift) > 1) {
          throw Error('Hands-off ' + width + 'px, hidden=' + hiddenOnly + ', page ' + cursors.length + ': drift ' + drift);
        }
      };
      enabled = true;
      schedule();
      await sample();
      if (cursors.length) throw Error('Automatic history continued past a scrollable viewport');
      for (let i = 1; i <= 13; i++) {
        root.querySelector('.history-load-button').click();
        for (let n = 0; n < 20 && !view.loadingMore; n++) await sample();
        if (!view.loadingMore || cursors.length !== i || cursors.at(-1) !== view.messageStart) throw Error('Expected manual page ' + i);
        await sample(); await sample();
        if (i === 10) {
          // Start a reply during the pending request, then grow that same row
          // as earlier items land. Neither update should move the reader.
          view.messages = [...view.messages, text(1999), { ...line('assistant', 'text', 'Stationary'), entryId: 'text-2000' }];
          view.messageEnd += 2;
          view.messageTotal = view.messageEnd;
          await view.updateComplete;
          await sample();
        }
        const page = [{ ...line('assistant', 'thinking', 'Hidden event'), entryId: 'event-' + i }];
        if (!hiddenOnly && i % 3) page.push(text(1000 + i));
        view.messages = [...page, ...view.messages];
        view.messageStart -= 100;
        view.loadingMore = false;
        await view.updateComplete;
        await sample();
        if (i === 10) {
          view.messages = [...view.messages.slice(0, -1), text(2000)];
          await view.updateComplete;
          await sample();
        }
      }
      for (let i = 0; i < 4; i++) await sample();
      const visibleText = [...scroller.querySelectorAll('article.msg formatted-text')].map(el => el.text);
      if (visibleText.at(-2) !== 'Stationary marker 1999' || visibleText.at(-1) !== 'Stationary marker 2000') {
        throw Error('Earlier history dropped or reordered the late prompt and reply');
      }
    } finally {
      enabled = false;
      cancelAnimationFrame(frame);
      fill?.dispose(); spacing?.(); stop?.(); view.remove();
      document.documentElement.removeAttribute('data-codeflare-events-hidden');
    }
  }
  checkpoint('sparse history');
  await verifySparseHistoryPaging();
  await exercise('foreground-history', verifyForegroundHistory);
  async function verifyForegroundHistory() {
    // Leave stock automatic paging ON. It can ask once at the top, then
    // needs a scroll away from that edge before it will ask again.
    const view = document.createElement('chat-view');
    view.style.cssText = 'height:720px;width:390px';
    view.behaviors = { ...view.behaviors, automaticHistory: true, rememberPosition: false };
    view.sessionId = 'foreground-history';
    view.historyReady = view.hasMore = true;
    view.messageTotal = view.messageEnd = 401;
    view.messageStart = 301;
    const hidden = () => line('assistant', 'thinking', 'Hidden event');
    view.messages = [...Array.from({ length: 97 }, hidden), ...['First', 'Second', 'Third'].map(t => line('assistant', 'text', t))];
    const cursors = [];
    view.onLoadMore = () => { cursors.push(view.messageStart); view.loadingMore = true; };
    document.documentElement.setAttribute('data-codeflare-events-hidden', '');
    document.body.append(view);
    let stop, spacing, frame, fill;
    const schedule = () => {
      if (frame === undefined) frame = requestAnimationFrame(() => { frame = undefined; fill(); });
    };
    const settle = async () => { for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame); };
    try {
      await view.updateComplete;
      const root = view.shadowRoot;
      root.adoptedStyleSheets = [...root.adoptedStyleSheets, theme, sheet];
      const chat = root.querySelector('.chat');
      fill = historyBackfill(root, schedule);
      stop = observeHistoryPosition(root, schedule);
      await settle();
      if (cursors.join() !== '301') throw Error('Expected the native top read: ' + cursors);
      window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
      view.loadingMore = false; // The suspended request settled without changing the saved range.
      await view.updateComplete;
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
      spacing = observeUserRowSpacing(root, schedule);
      await settle();
      if (cursors.join() !== '301,301' || chat.scrollHeight !== chat.clientHeight) {
        throw Error('Foreground stranded the native top cursor: ' + [cursors, chat.scrollHeight, chat.clientHeight]);
      }
      for (const cursor of [301, 201, 101]) {
        if (!view.loadingMore || cursors.at(-1) !== cursor) throw Error('Hidden page stalled: ' + cursors);
        const page = cursor === 101 ? Array.from({ length: 100 }, (_, i) => line('user', 'text', 'Older ' + i))
          : Array.from({ length: 100 }, hidden);
        view.messages = [...page, ...view.messages];
        view.messageStart -= page.length;
        view.loadingMore = false;
        await settle();
      }
      const visible = () => [...chat.querySelectorAll('formatted-text')].filter(el => el.offsetHeight).map(el => el.text);
      if (cursors.join() !== '301,301,201,101' || chat.scrollHeight <= chat.clientHeight
          || Math.abs(chat.scrollHeight - chat.clientHeight - chat.scrollTop) > 1
          || visible().join() !== [...Array.from({ length: 100 }, (_, i) => 'Older ' + i), 'First', 'Second', 'Third'].join()) {
        throw Error('Resumed pages must restore one ordered scrollable tail: ' + [cursors, visible().length, chat.scrollTop]);
      }
      // A late child layout can remove overflow without changing the host
      // size, the cursor or the classes watched by the spacing observer.
      for (const row of chat.querySelectorAll('article[data-speaker="user"]')) row.style.display = 'none';
      await settle();
      if (cursors.at(-1) !== 1 || cursors.length !== 5) throw Error('Lost overflow did not restart paging: ' + cursors);
    } finally {
      spacing?.(); stop?.(); fill?.dispose(); cancelAnimationFrame(frame);
      view.remove();
      document.documentElement.removeAttribute('data-codeflare-events-hidden');
    }
  }
  if (${qualifying}) {
    // Reuse the packaged scenarios without testing unrelated dashboard layouts.
    await exercise('questionnaire-entrance', verifyQuestionnaireEntrance);
    await exercise('questionnaire-handoff', verifyManualAnswerHandoff);
    await exercise('questionnaire-dismissal', verifyQuestionnaireDismissal);
    return;
  }
  checkpoint('packaged presentation');
  async function verifySparseHistoryPaging() {
    const view = document.createElement('chat-view');
    view.style.cssText = 'width:390px;height:720px';
    view.behaviors = { ...chat.behaviors, automaticHistory: false, rememberPosition: false };
    view.sessionId = 'sparse-history';
    view.historyReady = true;
    view.hasMore = true;
    view.messageTotal = view.messageEnd = 401;
    view.messageStart = 201;
    const hidden = () => line('assistant', 'thinking', 'Hidden event');
    view.messages = [...Array.from({ length: 197 }, hidden), ...['First', 'Second', 'Third'].map(text => line('assistant', 'text', text))];
    const cursors = [];
    view.onLoadMore = () => { cursors.push(view.messageStart); view.loadingMore = true; };
    document.documentElement.setAttribute('data-codeflare-events-hidden', '');
    document.body.append(view);
    let stop, frame, fill;
    try {
      await view.updateComplete;
      const transcript = view.shadowRoot;
      transcript.adoptedStyleSheets = [...transcript.adoptedStyleSheets, sheet];
      const scroller = transcript.querySelector('.chat');
      fill = historyBackfill(transcript);
      stop = observeUserRowSpacing(transcript, () => {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(fill);
      });
      for (const cursor of [201, 101]) {
        for (let i = 0; i < 20 && !view.loadingMore; i++) await new Promise(requestAnimationFrame);
        if (!view.loadingMore || cursors.at(-1) !== cursor) throw Error('History stalled at ' + cursor + ': ' + cursors);
        if (scroller.scrollHeight > scroller.clientHeight) throw Error('Unexpected sparse history scroll range at ' + cursor);
        const page = cursor === 201 ? Array.from({ length: 100 }, hidden)
          : Array.from({ length: 100 }, (_, i) => line('user', 'text', 'Older reply ' + i));
        view.messages = [...page, ...view.messages];
        view.messageStart -= page.length;
        view.hasMore = view.messageStart > 0;
        view.loadingMore = false;
        await view.updateComplete;
      }
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
      if (cursors.join() !== '201,101' || scroller.scrollHeight <= scroller.clientHeight) {
        throw Error('History must fill a short viewport and stop without a swipe');
      }
      transcript.querySelector('.history-load-button').click();
      if (cursors.join() !== '201,101,1') throw Error('Earlier messages must remain available manually');
    } finally {
      fill?.dispose(); stop?.();
      cancelAnimationFrame(frame);
      view.remove();
      document.documentElement.removeAttribute('data-codeflare-events-hidden');
    }
  }
  const stopSpacing = observeUserRowSpacing(root);
  try { await verifyVibePresentation(); } finally { stopSpacing(); }
  async function verifyVibePresentation() {
    // Mount fresh rows so the pending state is checked before the first deferred render.
    chat.messages = [];
    await chat.updateComplete;
    chat.messages = messages;
    await chat.updateComplete;
    const userRow = root.querySelector('article.msg.user');
    const agentRow = root.querySelector('article.msg.assistant');
    const user = getComputedStyle(userRow), agent = getComputedStyle(agentRow);
    const color = value => {
      surface.style.color = value;
      const context = document.createElement('canvas').getContext('2d');
      context.fillStyle = getComputedStyle(surface).color;
      context.fillRect(0, 0, 1, 1);
      return [...context.getImageData(0, 0, 1, 1).data].join(',');
    };
    function checkTurns() {
      if (color(user.backgroundColor) !== color('#00baff30') || agent.backgroundColor !== 'rgba(0, 0, 0, 0)'
          || user.borderRightWidth !== '2px' || agent.borderLeftWidth !== user.borderRightWidth
          || user.borderLeftWidth !== '0px' || agent.borderRightWidth !== '0px'
          || user.borderRadius !== '0px' || agent.borderRadius !== '0px'
          || !(agentRow.getBoundingClientRect().top > userRow.getBoundingClientRect().bottom)
          || Math.abs(userRow.getBoundingClientRect().width - agentRow.getBoundingClientRect().width) > 1) {
        throw Error('Vibe turns must have full-width rows, mirrored square accent edges, and separation');
      }
      for (const accent of ['#00baff', '#ff0000']) {
        chat.style.setProperty('--codeflare-prompt-focus', accent);
        if (color(user.borderRightColor) !== color(accent) || color(agent.borderLeftColor) !== color('#818181')) {
          throw Error('The user edge must follow the accent while the agent edge stays gray');
        }
      }
      chat.style.removeProperty('--codeflare-prompt-focus');
    }
    const speakers = [[userRow, 'right'], [agentRow, 'left']].map(([row, alignment]) => [row.querySelector('formatted-text'), alignment]);
    await Promise.all(speakers.map(([text]) => text.updateComplete));
    function checkText(shadow, selector, alignment) {
      const text = shadow.querySelector(selector);
      const style = text && getComputedStyle(text);
      if (!text?.checkVisibility() || !text.textContent.trim() || style.textAlign !== alignment
          || style.fontSize !== '14px' || style.fontWeight !== '400' || style.color !== 'rgb(232, 232, 232)') {
        throw Error('Visible Vibe ' + selector + ' text must align ' + alignment + ' and use regular soft-white type');
      }
    }
    for (const [text, alignment] of speakers) {
      const shadow = text.shadowRoot;
      shadow.adoptedStyleSheets = [...shadow.adoptedStyleSheets, sheet];
      checkText(shadow, '.pending-source', alignment);
    }
    for (const [text, alignment] of speakers) {
      const shadow = text.shadowRoot;
      for (let frame = 0; frame < 60 && !shadow.querySelector('.enhanced-content p')?.checkVisibility(); frame++) {
        await new Promise(requestAnimationFrame);
      }
      checkText(shadow, '.enhanced-content p', alignment);
      text.style.setProperty('--codeflare-ui-scale', '0.9');
      if (getComputedStyle(shadow.querySelector('.enhanced-content p')).fontSize !== '12.6px') {
        throw Error('Rendered Vibe prose did not follow the compact scale');
      }
      text.style.removeProperty('--codeflare-ui-scale');
    }
    checkTurns();

    for (const [row, alignment] of [[userRow, 'right'], [agentRow, 'left']]) {
      const paragraph = row.querySelector('formatted-text').shadowRoot.querySelector('.enhanced-content p').getBoundingClientRect();
      const bounds = row.querySelector('.message-frame--corner').getBoundingClientRect();
      if (Math.abs((paragraph.top + paragraph.bottom) - (bounds.top + bounds.bottom)) > 2) {
        throw Error(alignment + '-aligned single-line history text must be centered without reserving menu space');
      }
    }

    const execution = { type: 'toolExecution', toolName: 'bash', toolCallId: 'fixture', args: { command: 'echo ' + 'sample'.repeat(30) } };
    const longPrompt = line('user', 'text', 'A long prompt that should wrap without widening the conversation. '.repeat(16));
    const replyWithActivity = { role: 'assistant', parts: [{ type: 'toolCall', toolName: 'read', summary: 'Grouped activity' },
      { type: 'text', text: '# Reply after activity' }] };
    // Saved disclosure state falls back to the last message index. Index 3 was
    // opened by the SYSTEM fixture, so give each saved group its own identity.
    chat.messages = [longPrompt, line('assistant', 'thinking', 'Checking the file'),
      { role: 'tool', parts: [{ ...execution, status: 'success', resultText: 'ready' }] },
      { ...replyWithActivity, entryId: 'saved-multi-event' }];
    chat.messageTotal = chat.messages.length;
    await chat.updateComplete;
    await verifyVibeEventBars(root.querySelector('details.event-group'));
    const viewport = root.querySelector('.chat');
    await checkCollapsedLayout('saved multi-event');
    chat.messages = [longPrompt, { ...replyWithActivity, entryId: 'saved-single-event' }];
    chat.messageTotal = chat.messages.length;
    await chat.updateComplete;
    if (getComputedStyle(viewport).scrollbarWidth !== 'none' || getComputedStyle(viewport).overflowY !== 'auto') {
      throw Error('Vibe transcript must scroll without a visible scrollbar');
    }
    async function verifyVibeEventBars(completed) {
      const area = document.body.appendChild(document.createElement('notification-area'));
      try {
        area.groups = [{ items: ['info', 'warning', 'error'].map(severity => ({
          id: severity, severity, source: 'browser', message: 'Fixture ' + severity,
        })) }];
        await area.updateComplete;
        const noticeRoot = area.shadowRoot;
        noticeRoot.adoptedStyleSheets = [...noticeRoot.adoptedStyleSheets, theme];
        const header = noticeRoot.querySelector('.notification-header');
        const countColor = severity => getComputedStyle(header.querySelector('.notification-count.' + severity)).color;
        const warning = countColor('warning'), error = countColor('error');
        noticeRoot.adoptedStyleSheets = [...noticeRoot.adoptedStyleSheets, sheet];
        const quiet = style => style.fontSize === '14px' && style.fontWeight === '400' && style.color === 'rgb(188, 188, 188)';
        const title = getComputedStyle(header.querySelector('.notification-heading'));
        if (!quiet(title) || countColor('info') !== 'rgb(146, 146, 146)' || warning === error
            || countColor('warning') !== warning || countColor('error') !== error) {
          throw Error('Dim informational counts without changing warning and error cues');
        }
        async function checkDisclosure(group, live) {
          // The renderer may reuse a disclosure element across transcript updates.
          const label = live ? 'live events' : 'events';
          const summary = group?.querySelector('summary');
          const heading = summary?.querySelector('.label');
          if (!summary || heading?.textContent.trim().toLowerCase() !== label) throw Error('Missing ' + label + ' disclosure');
          const initiallyOpen = group.open;
          const setDisclosure = async open => {
            if (group.open !== open) summary.click();
            await new Promise(requestAnimationFrame);
            await chat.updateComplete;
            if (group.open !== open) throw Error(label + ' failed to ' + (open ? 'expand' : 'collapse'));
          };
          const checkChevron = open => {
            const arrow = getComputedStyle(summary, '::before');
            const width = open ? arrow.borderBlockStartWidth : arrow.borderInlineStartWidth;
            const paint = open ? arrow.borderBlockStartColor : arrow.borderInlineStartColor;
            if (arrow.content === 'none' || arrow.display === 'none' || arrow.visibility !== 'visible'
                || Number(arrow.opacity) <= 0 || parseFloat(width) <= 0 || color(paint).endsWith(',0')) {
              throw Error(label + ' must show a chevron when ' + (open ? 'expanded' : 'collapsed'));
            }
          };
          try {
            await setDisclosure(false);
            const visibility = { opacityProperty: true, visibilityProperty: true };
            if (!summary.checkVisibility(visibility) || !heading.checkVisibility(visibility)
                || color(getComputedStyle(heading).color).endsWith(',0')) {
              throw Error(label + ' must show its collapsed control and label');
            }
            const style = getComputedStyle(summary);
            checkChevron(false);
            const outlined = ['Top', 'Right', 'Bottom', 'Left'].every(side =>
              style['border' + side + 'Style'] === 'solid' && parseFloat(style['border' + side + 'Width']) >= 1
              && !color(style['border' + side + 'Color']).endsWith(',0'));
            if (getComputedStyle(heading).fontSize !== '14px' || !outlined
                || summary.getBoundingClientRect().width >= group.getBoundingClientRect().width
                || getComputedStyle(group).backgroundColor !== 'rgba(0, 0, 0, 0)') {
              throw Error(label + ' must use a compact outlined disclosure, not a full-width bar');
            }
            const headerPaint = () => {
              const headerStyle = getComputedStyle(summary), labelStyle = getComputedStyle(heading);
              return [headerStyle.borderTop, headerStyle.borderRadius,
                labelStyle.color, labelStyle.fontSize, labelStyle.fontWeight,
                getComputedStyle(summary.querySelector('span:last-child')).color].join('|');
            };
            const collapsedPaint = headerPaint();
            if (color(style.backgroundColor).endsWith(',255')) throw Error(label + ' must keep its translucent collapsed background');
            const textRange = document.createRange();
            textRange.selectNodeContents(summary.querySelector('span:last-child'));
            if (style.paddingInlineEnd !== '12px' || summary.getBoundingClientRect().right - textRange.getBoundingClientRect().right < 12
                || Math.abs((summary.getBoundingClientRect().top + summary.getBoundingClientRect().bottom)
                  - (heading.getBoundingClientRect().top + heading.getBoundingClientRect().bottom)) > 2) {
              throw Error(label + ' must center its label and fit its count with trailing space');
            }
            const collapsedInset = summary.getBoundingClientRect().left - group.getBoundingClientRect().left;
            await setDisclosure(true);
            checkChevron(true);
            const expandedInset = summary.getBoundingClientRect().left - group.getBoundingClientRect().left;
            if (Math.abs(expandedInset - collapsedInset) > 1) {
              throw Error(label + ' must keep its visible left inset when expanded');
            }
            if (!color(getComputedStyle(summary).backgroundColor).endsWith(',255')) {
              throw Error(label + ' must hide scrolling content behind its expanded header');
            }
            if (headerPaint() !== collapsedPaint || getComputedStyle(group).borderLeftWidth !== '0px'
                || Math.abs(group.getBoundingClientRect().right - summary.getBoundingClientRect().right - 12) > 1
                || !group.querySelector('.group-body')?.checkVisibility()) {
              throw Error(label + ' must retain header styling at full content width and reveal its details');
            }
            const body = group.querySelector('.group-body');
            // Check the paint that reaches the user, including the nested renderer.
            const quiet = (parent, selector) => {
              const node = parent.querySelector(selector);
              if (!node?.checkVisibility()) throw Error(label + ' missing visible ' + selector);
              if (getComputedStyle(node).backgroundColor !== 'rgba(0, 0, 0, 0)') {
                throw Error(label + ' must not paint an opaque stripe at ' + selector);
              }
              return node;
            };
            // Compare actual foregrounds with the opaque Graphite base beneath
            // the translucent conversation, not with the notification tray.
            const luminance = paint => {
              const [r, g, b] = color(paint).split(',').map(channel => {
                const value = Number(channel) / 255;
                return value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4;
              });
              return .2126 * r + .7152 * g + .0722 * b;
            };
            const readable = (node, name) => {
              assertTextSize(node, name);
              const ink = luminance(getComputedStyle(node).color);
              if ((ink + .05) / (luminance('#181818') + .05) < 4.5) throw Error(name + ' has insufficient contrast');
            };
            quiet(group, '.group-body');
            const row = quiet(body, '.group-msg.tool');
            if (!live) {
              quiet(body, '.group-msg.assistant');
              quiet(body, '.tool-line');
              quiet(body, '.tool-line > .ui-transcript-heading');
              quiet(body, '.thinking');
              quiet(body, '.thinking > summary');
              const divider = getComputedStyle(row);
              if (!row.previousElementSibling?.checkVisibility() || divider.borderBlockStartWidth !== '1px'
                  || divider.borderBlockStartStyle !== 'solid' || color(divider.borderBlockStartColor) !== color('var(--pi-border-muted)')) {
                throw Error('Adjacent saved events must have a subtle visible separator');
              }
            }
            const tool = row.querySelector('tool-execution-view');
            if (!tool) throw Error(label + ' missing tool execution');
            await tool.updateComplete;
            const details = tool.shadowRoot;
            details.adoptedStyleSheets = [...details.adoptedStyleSheets, sheet];
            quiet(details, live ? '.tool-card.running' : '.tool-card.success');
            quiet(details, '.tool-header');
            const toggle = quiet(details, 'details.text-body > summary');
            readable(details.querySelector('.tool-title .summary'), 'Tool command');
            readable(details.querySelector('.status-label'), 'Tool status');
            readable(toggle, 'Tool disclosure');
            if (!live) {
              const toggled = new Promise(resolve => toggle.parentElement.addEventListener('toggle', resolve, { once: true }));
              toggle.click();
              await toggled;
              await tool.updateComplete;
              const output = details.querySelector('.detail-result pre');
              if (!output?.checkVisibility() || output.textContent !== 'ready') throw Error('Tool details must still reveal the result');
              readable(output, 'Tool result');
            }
          } finally { await setDisclosure(initiallyOpen); }
        }
        await checkDisclosure(completed, false);
        // Drive the pinned renderer's live tail, not a manually applied CSS class.
        const original = chat.messages;
        const previousActivity = chat.activity;
        try {
          chat.activity = { phase: 'active', label: 'running tool', detail: 'bash' };
          chat.messages = [original[0], { role: 'tool', parts: [{ ...execution, status: 'running' }] }];
          chat.messageTotal = chat.messages.length;
          await chat.updateComplete;
          const live = root.querySelector('details.event-group.live');
          if (!live?.open) throw Error('A new active tail still opens its Live events by default');
          await checkDisclosure(live, true);
        } finally {
          chat.activity = previousActivity;
          chat.messages = original;
          chat.messageTotal = original.length;
          await chat.updateComplete;
        }
      } finally { area.remove(); }
    }
    chat.style.blockSize = '120px';
    viewport.scrollTop = 40;
    if (viewport.scrollTop <= 0) throw Error('Transcript still scrolls when the scrollbar is hidden');
    viewport.scrollTop = 0;
    chat.style.removeProperty('block-size');
    async function checkCollapsedLayout(label) {
      const prompt = root.querySelector('article[data-speaker="user"]');
      const activity = root.querySelector('details.event-group');
      const reply = root.querySelector('article[data-speaker="assistant"]');
      if (!prompt || !activity || !reply) throw Error(label + ': expected prompt, activity and reply');
      const menuBounds = row => row.querySelector('pi-message-actions-menu').getBoundingClientRect();
      for (const width of [390, 1000]) {
        chat.style.inlineSize = width + 'px';
        await new Promise(requestAnimationFrame);
        await chat.updateComplete;
        const p = prompt.getBoundingClientRect(), a = activity.getBoundingClientRect(), r = reply.getBoundingClientRect();
        const userMenu = menuBounds(prompt), agentMenu = menuBounds(reply);
        if (userMenu.left > p.left + 20 || agentMenu.right < r.right - 20
            || Math.abs((p.bottom - userMenu.bottom) - (r.bottom - agentMenu.bottom)) > 1) {
          throw Error(label + ': message menus must stay at opposite corners and share their bottom offset at ' + width + 'px');
        }
        const chatWidth = chat.getBoundingClientRect().width;
        const { clientWidth, scrollWidth } = viewport;
        const above = a.top - p.bottom, below = r.top - a.bottom;
        if (Math.abs(chatWidth - width) > 1 || Math.abs(p.width - clientWidth) > 1
            || scrollWidth > clientWidth + 1 || Math.abs(r.width - p.width) > 1 || Math.abs(r.left - p.left) > 1
            || above <= 0 || Math.abs(above - below) > 1 || activity.open) {
          throw Error(label + ': expected full-width turns and equal gaps around collapsed activity: ' + JSON.stringify({
            width, chatWidth, clientWidth, scrollWidth, promptWidth: p.width, replyWidth: r.width,
            leftOffset: r.left - p.left, above, below, open: activity.open,
          }));
        }
      }
      return { activity, reply };
    }
    const { activity, reply } = await checkCollapsedLayout('saved single-event');
    activity.open = true;
    activity.dispatchEvent(new Event('toggle'));
    await chat.updateComplete;
    assertTextSize(activity.querySelector('.tool-line > .ui-transcript-heading'), 'expanded tool heading');
    const headingText = reply.querySelector('formatted-text');
    await headingText.updateComplete;
    const headingRoot = headingText.shadowRoot;
    headingRoot.adoptedStyleSheets = [...headingRoot.adoptedStyleSheets, sheet];
    for (let frame = 0; frame < 60 && !headingRoot.querySelector('h1'); frame++) await new Promise(requestAnimationFrame);
    const heading = headingRoot.querySelector('h1');
    assertTextSize(heading, 'rendered Markdown heading');
    if (getComputedStyle(heading).fontWeight !== '600' || getComputedStyle(heading).color !== 'rgb(232, 232, 232)') {
      throw Error('Content headings must be semibold in the same soft white as messages');
    }
    const beforeGap = chat.messages;
    try {
      const questionnaire = { role: 'assistant', parts: [{ type: 'text', codeflareQuestionnaire: true,
        text: '### Questionnaire\\n\\nFixture question? Answer: Yes' }] };
      const tool = { role: 'assistant', parts: [{ type: 'toolCall', toolName: 'read', summary: 'Fixture activity' }] };
      chat.messages = [line('user', 'text', 'First'), tool, questionnaire, tool, line('assistant', 'text', 'Reply')];
      await chat.updateComplete;
      const [first, saved, last] = root.querySelectorAll('article[data-speaker]');
      const [above, below] = root.querySelectorAll('details.event-group');
      for (const events of [above, below]) {
        if (events.open) events.querySelector('summary').click();
      }
      await new Promise(requestAnimationFrame);
      await chat.updateComplete;
      chat.style.inlineSize = '390px';
      const bounds = node => node.getBoundingClientRect();
      for (const [before, events, after] of [[first, above, saved], [saved, below, last]]) {
        if (events.open) throw Error('Expected collapsed Events before measuring gaps');
        const summary = bounds(events.querySelector('summary'));
        const top = summary.top - bounds(before).bottom;
        const bottom = bounds(after).top - summary.bottom;
        const left = summary.left - bounds(root.querySelector('.chat')).left;
        if (top <= 0 || Math.abs(bottom - top) > 1 || Math.abs(left - top) > 1) {
          throw Error('Collapsed Events need equal visible left, top and bottom gaps: ' + [left, top, bottom].join(', '));
        }
      }
      const prompt = text => line('user', 'text', text);
      const system = line('system', 'text', 'Hidden system row');
      const replyTo = text => line('assistant', 'text', text);
      const image = () => ({ role: 'tool', parts: [{ type: 'image', mimeType: 'image/gif',
        data: 'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7' }] });
      chat.messages = [image()];
      await chat.updateComplete;
      if (!root.querySelector('.chat > article.tool-image-output pi-web-transcript-image')) {
        throw Error('Standalone Pi Web must retain inline tool images');
      }
      history.replaceState(null, '', '/api/pi-web/presentation/');
      for (const width of [390, 1000]) {
        chat.style.inlineSize = width + 'px';
        const inspection = { ...image(), entryId: 'inspection-' + width };
        chat.messages = [replyTo('Reply'), tool, { ...image(), entryId: 'first-' + width }, inspection, prompt('Next'),
          { role: 'user', parts: image().parts }, replyTo('[Report](https://example.test/report.pdf)')];
        await chat.updateComplete;
        const group = root.querySelector('details.event-group');
        if (!group || group.open || root.querySelector('.tool-image-output')
            || !root.querySelector('article.msg.user pi-web-transcript-image')?.checkVisibility()) {
          throw Error('Closed Events should defer inspections but retain user images');
        }
        const toggle = async node => {
          node.open = !node.open;
          node.dispatchEvent(new Event('toggle'));
          await chat.updateComplete;
        };
        const menu = row => row.querySelector('pi-message-actions-menu').shadowRoot.querySelector('button[aria-controls="actions"]');
        const aligned = button => {
          const replyButton = menu(root.querySelector('article.msg.assistant'));
          if (!button.checkVisibility() || Math.abs(bounds(button).right - bounds(replyButton).right) > 1
              || bounds(button).width !== bounds(replyButton).width || bounds(button).height !== bounds(replyButton).height) {
            throw Error('Right menu edges or hit areas differ at ' + width);
          }
        };
        await toggle(group);
        const output = group.querySelector('.tool-image-output');
        if (output?.querySelectorAll('pi-web-transcript-image').length !== 2
            || !output.querySelector('summary')?.checkVisibility() || !group.querySelector('.tool-line')) {
          throw Error('Tool and grouped images must share one disclosure at ' + width + 'px');
        }
        await toggle(output.querySelector('.image-output-sources'));
        const sources = output.querySelectorAll('.image-output-source');
        if (sources.length !== 2) throw Error('Both sources must open');
        for (const source of sources) aligned(menu(source));
        await toggle(group);
        if (root.querySelector('.tool-image-output')) throw Error('Collapsed output still mounted');
        chat.messages = [replyTo('Reply'), { ...image(), entryId: 'single-' + width,
          parts: [{ type: 'toolResult', toolName: 'read', resultText: 'Image' }, ...image().parts] }];
        await chat.updateComplete;
        const single = root.querySelector('details.event-group');
        if (!single.open) await toggle(single);
        aligned(menu(single.querySelector('.group-msg.tool')));
        const toolButton = menu(single.querySelector('.tool-image-output'));
        aligned(toolButton);
        toolButton.focus();
        toolButton.click();
        await new Promise(requestAnimationFrame);
        if (!toolButton.getRootNode().querySelector('#actions:popover-open')) throw Error('Tool menu did not open');
        toolButton.click();
      }
      document.documentElement.setAttribute('data-codeflare-events-hidden', '');
      chat.style.inlineSize = '390px';
      for (const [label, rows, expected] of [
        ['direct prompts', [prompt('First'), prompt('Second')], [3]],
        ['single tool image', [prompt('Show'), image(), prompt('Next')], [3]],
        ['tool images across hidden activity', [prompt('Show'), tool, image(), tool, image(), system, prompt('Next')], [3]],
        ['prompts around system and Events', [prompt('First'), tool, system, tool, prompt('Second')], [3]],
        ['prompt to questionnaire around hidden rows', [prompt('First'), system, tool, system, questionnaire], [3]],
        ['questionnaire to prompt', [questionnaire, prompt('Next')], [3]],
        ['questionnaire between direct replies', [replyTo('Before'), questionnaire, replyTo('After')], [8, 8]],
        ['questionnaire between replies across hidden rows', [replyTo('Before'), system, tool, questionnaire,
          tool, system, replyTo('After')], [8, 8]],
        ['prompt between replies across hidden rows', [replyTo('Before'), system, tool, prompt('Beginner'),
          tool, system, replyTo('After')], [8, 8]],
      ]) {
        chat.messages = rows;
        await chat.updateComplete;
        const visible = [...root.querySelectorAll('.chat > .msg')].filter(row => row.checkVisibility());
        if (visible.length !== expected.length + 1) throw Error(label + ': unexpected visible row count');
        expected.forEach((spacing, i) => {
          const before = visible[i], after = visible[i + 1];
          const gap = bounds(after).top - bounds(before).bottom;
          if (Math.abs(gap - spacing) > 0.1 || parseFloat(getComputedStyle(before).borderBlockEndWidth) !== 0
              || parseFloat(getComputedStyle(after).borderBlockStartWidth) !== 0) {
            throw Error(label + ': expected a divider-free ' + spacing + 'px gap, observed ' + gap + 'px');
          }
        });
      }
    } finally {
      history.replaceState(null, '', originalPath);
      document.documentElement.removeAttribute('data-codeflare-events-hidden');
      chat.messages = beforeGap;
      await chat.updateComplete;
    }
    chat.style.removeProperty('inline-size');
    chat.messages = messages;
    chat.messageTotal = messages.length;
    await chat.updateComplete;
  }
  function assertTextSize(target, label) {
    if (!target?.checkVisibility() || getComputedStyle(target).fontSize !== '14px') throw Error(label + ' must use 14px type');
  }
  const typeStatus = { model: { id: 'fixture-model', provider: 'fixture' }, thinkingLevel: 'off',
    tokens: { input: 100, output: 30 }, contextUsage: { percent: 5, contextWindow: 2600 }, cost: 0, pendingMessageCount: 1 };
  await verifyVibeToolBadge();
  async function verifyVibeToolBadge() {
    const layout = document.body.appendChild(document.createElement('conversation-layout'));
    layout.activity = { phase: 'active', label: 'running tool', detail: 'bash' };
    await layout.updateComplete;
    const layoutRoot = layout.shadowRoot;
    const dock = layoutRoot.querySelector('.activity-dock');
    const position = () => {
      const { x, y, width, height } = dock.getBoundingClientRect();
      const parent = layout.getBoundingClientRect();
      return [x + width / 2 - parent.x, y - parent.y, height];
    };
    const resting = position();
    layoutRoot.adoptedStyleSheets = [...layoutRoot.adoptedStyleSheets, sheet];
    if (getComputedStyle(dock.querySelector('.activity-text')).fontSize !== '12px'
        || position().some((value, i) => Math.abs(value - resting[i]) > 1)) {
      throw Error('Tool status must use 12px text without moving the badge or changing its height');
    }
    for (const scale of [0.8, 1.2]) {
      layout.style.setProperty('--codeflare-ui-scale', String(scale));
      const size = getComputedStyle(dock.querySelector('.activity-text')).fontSize;
      if (Math.abs(parseFloat(size) - 12 * scale) > 0.01) throw Error('Unexpected tool label size at scale ' + scale + ': ' + size);
    }
    layout.remove();
  }
  const composer = document.body.appendChild(document.createElement('prompt-editor'));
  const status = document.body.appendChild(document.createElement('status-bar'));
  composer.status = status.status = typeStatus;
  await Promise.all([composer.updateComplete, status.updateComplete]);
  status.shadowRoot.adoptedStyleSheets = [...status.shadowRoot.adoptedStyleSheets, theme, sheet];
  composer.shadowRoot.adoptedStyleSheets = [...composer.shadowRoot.adoptedStyleSheets, theme];
  assertTextSize(status.shadowRoot.querySelector('.bar > span:last-child'), 'queued footer count');
  const boundary = root.querySelector('.history-boundary');
  assertTextSize(root.querySelector('article.msg.user'), 'user message');
  assertTextSize(root.querySelector('article.msg.assistant'), 'agent message');
  assertTextSize(boundary.querySelector('span'), 'history boundary');
  assertTextSize(boundary.querySelector('small'), 'history range');
  assertTextSize(status.shadowRoot.querySelector('.bar > .context'), 'footer context usage');
  composer.chatNavigation = document.createElement('button');
  composer.chatNavigation.textContent = 'Jump to end';
  composer.canStop = true;
  await composer.updateComplete;
  const editor = composer.shadowRoot;
  const attach = editor.querySelector('[data-composer-action="attach"]');
  const checkPopupSurface = (name, panel, foreground, expected) => {
    const style = getComputedStyle(panel);
    if (!panel.checkVisibility() || style.backgroundColor !== expected || style.opacity !== '1'
        || getComputedStyle(foreground).opacity !== '1') {
      throw Error(name + ': expected a visible 90%-opaque background with opaque content, got ' + style.backgroundColor);
    }
  };
  const applyTheme = element => {
    const shadow = element.shadowRoot;
    shadow.adoptedStyleSheets = [...shadow.adoptedStyleSheets, theme];
  };
  const autocomplete = editor.querySelector('autocomplete-menu');
  autocomplete.items = [{ kind: 'command', insertText: '/help', detail: 'builtin' }];
  await autocomplete.updateComplete;
  applyTheme(autocomplete);
  const completions = autocomplete.shadowRoot.querySelector('.menu');
  if (!completions.matches(':popover-open')) completions.showPopover();
  checkPopupSurface('Slash commands', completions, completions.querySelector('strong'), 'rgba(34, 34, 34, 0.9)');
  completions.hidePopover();
  const attachments = editor.querySelector('#attach-source-panel');
  attachments.showPopover();
  checkPopupSurface('Attachment sources', attachments, attachments.querySelector('button'), 'rgba(34, 34, 34, 0.9)');
  attachments.hidePopover();
  for (const [tag, name] of [['model-picker', 'Model picker'], ['command-picker', 'Reasoning picker']]) {
    const picker = document.body.appendChild(document.createElement(tag));
    picker.title = name;
    picker.options = [];
    await picker.updateComplete;
    const modal = picker.shadowRoot.querySelector('modal-surface');
    await modal.updateComplete;
    applyTheme(modal);
    checkPopupSurface(name, modal.shadowRoot.querySelector('.surface'), picker.shadowRoot.querySelector('header'), 'rgba(24, 24, 24, 0.9)');
    picker.remove();
  }
  async function verifyQuestionnaireInputLayout() {
    const url = location.href;
    history.replaceState(null, '', '/api/pi-web/questionnaire-fixture/');
    const view = document.body.appendChild(document.createElement('chat-view'));
    view.setAttribute('data-codeflare-embedded-vibe', '');
    const frame = () => new Promise(requestAnimationFrame);
    try {
      view.style.cssText = 'width:390px; height:500px';
      view.messages = Array.from({ length: 60 }, (_, i) => line('user', 'text', 'Earlier message ' + i));
      view.messageTotal = view.messages.length;
      view.historyReady = true;
      const dialog = { dialogId: 'long-questionnaire', kind: 'input', placeholder: '1,3; custom answer',
        timeoutAt: new Date(Date.now() + 300_000).toISOString(), title: 'What would you like to include? ' + 'Choose an option with a long explanation. '.repeat(60) };
      view.pendingDialogs = [{ ...dialog, codeflareQuestionId: '10000000-0000-4000-8000-000000000002' }];
      await view.updateComplete;
      const viewport = view.shadowRoot.querySelector('.chat');
      const answer = viewport.querySelector('extension-dialog-card.open-dialog-card');
      await answer.updateComplete;
      applyTheme(answer);
      view.shadowRoot.adoptedStyleSheets = [...view.shadowRoot.adoptedStyleSheets, sheet];
      answer.shadowRoot.adoptedStyleSheets = [...answer.shadowRoot.adoptedStyleSheets, sheet];
      const root = answer.shadowRoot;
      const checkQuestionEdge = surface => {
        const user = getComputedStyle(view.shadowRoot.querySelector('article[data-speaker="user"]'));
        const card = getComputedStyle(surface);
        if (user.borderRightWidth !== '2px' || card.borderRightWidth !== user.borderRightWidth || card.borderLeftWidth !== '0px') {
          throw Error('Expected only the user message edge on the questionnaire: ' + [card.borderLeftWidth, card.borderRightWidth]);
        }
      };
      const question = root.querySelector('.card-header');
      const input = root.querySelector('input[name="dialog-answer"]');
      const actions = [...root.querySelectorAll('.dialog-footer button')];
      const canvas = document.createElement('canvas').getContext('2d');
      const rgba = color => {
        canvas.clearRect(0, 0, 1, 1);
        canvas.fillStyle = color;
        canvas.fillRect(0, 0, 1, 1);
        return [...canvas.getImageData(0, 0, 1, 1).data].join(',');
      };
      const canHit = element => {
        const rect = element.getBoundingClientRect();
        const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
        let target = element;
        for (let tree = target.getRootNode(); ; tree = target.getRootNode()) {
          if (!target.contains(tree.elementFromPoint(x, y))) return false;
          if (!(tree instanceof ShadowRoot)) return true;
          target = tree.host;
        }
      };
      for (const [width, height, themeColor, solid] of [[390, 240, '#18181833', '#181818'],
        [768, 285, '#c6d9ec80', '#c6d9ec'], [1280, 320, '#18181833', '#181818']]) {
        view.style.cssText = 'width:' + width + 'px; height:500px; --pi-bg:' + themeColor;
        input.focus();
        await frame();
        if (viewport.scrollHeight <= viewport.clientHeight || root.activeElement !== input) {
          throw Error('A focused questionnaire must have preceding scrollable history');
        }
        view.style.height = height + 'px';
        window.dispatchEvent(new Event('resize'));
        const formFits = () => {
          const field = input.getBoundingClientRect(), header = question.getBoundingClientRect();
          const visible = viewport.getBoundingClientRect();
          return root.activeElement === input && input.checkVisibility() && !input.disabled
            && header.bottom <= field.top + 0.5 && header.top >= visible.top - 0.5
            && actions.length === 2 && actions.every(button => {
              const bounds = button.getBoundingClientRect();
              return button.checkVisibility() && !button.disabled && bounds.top >= field.bottom - 0.5 && bounds.bottom <= visible.bottom + 0.5;
            });
        };
        const formIsReachable = () => formFits() && [input, ...actions].every(canHit);
        question.scrollTop = 0;
        // Stock follows the transcript tail on resize; measure the baseline only after that position settles.
        let stableFrames = 0;
        let previousTop = viewport.scrollTop;
        for (let i = 0; i < 30 && stableFrames < 3; i++) {
          await frame();
          const top = viewport.scrollTop;
          stableFrames = top === previousTop && formIsReachable() ? stableFrames + 1 : 0;
          previousTop = top;
        }
        if (stableFrames < 3) throw Error('Answer form did not settle into reach at ' + width + 'px; transcript top=' + previousTop);
        const transcriptTop = viewport.scrollTop;
        question.scrollTop = question.scrollHeight;
        await frame();
        if (question.scrollTop <= 0) throw Error('Question did not scroll at ' + width + 'px; extent=' + question.scrollHeight + ', height=' + question.clientHeight);
        if (viewport.scrollTop !== transcriptTop) throw Error('Transcript moved at ' + width + 'px: ' + transcriptTop + ' -> ' + viewport.scrollTop);
        if (!formIsReachable()) throw Error('Answer controls obstructed after question scroll at ' + width + 'px');
        checkQuestionEdge(root.querySelector('.open-card'));
        const paint = getComputedStyle(input).backgroundColor;
        if (rgba(paint) !== rgba(solid)) throw Error('Unexpected answer field paint at ' + width + 'px: ' + paint);
      }
      const titleOnly = 'What would you like?\\n\\nType your answer:';
      for (const [id, title, placeholder, color, position, codeflareQuestionId] of [
        ['title-only', titleOnly, undefined, '#181818', 'static'],
        ['localized-input', 'Wähle einen Namen.', 'Eigene Antwort', '#181818', 'static', '10000000-0000-4000-8000-000000000001'],
        ['ordinary', 'Name this workspace', 'Workspace name', 'rgba(24, 24, 24, 0.9)', 'sticky'],
      ]) {
        view.pendingDialogs = [{ ...dialog, dialogId: id, title, placeholder, codeflareQuestionId }];
        await view.updateComplete;
        const variant = viewport.querySelector('extension-dialog-card.open-dialog-card');
        await variant.updateComplete;
        const shadow = variant.shadowRoot;
        if (!shadow.adoptedStyleSheets.includes(theme)) applyTheme(variant);
        if (!shadow.adoptedStyleSheets.includes(sheet)) shadow.adoptedStyleSheets = [...shadow.adoptedStyleSheets, sheet];
        if (rgba(getComputedStyle(shadow.querySelector('.dialog-input')).backgroundColor) !== rgba(color)
            || getComputedStyle(shadow.querySelector('.card-header')).position !== position) {
          throw Error(id + ' input must have the expected surface and heading behavior');
        }
        if (codeflareQuestionId) {
          const heading = shadow.querySelector('#extension-dialog-heading');
          const text = heading.querySelector('.codeflare-question-text');
          if (text?.textContent !== title || getComputedStyle(text).fontWeight !== '400') {
            throw Error('Tagged localized input must use regular question text');
          }
        }
      }
      const produced = ${JSON.stringify(questionnaireDialogs).replaceAll('<', '\\u003c')};
      view.pendingDialogs = [produced.select];
      await view.updateComplete;
      const select = viewport.querySelector('extension-dialog-card.open-dialog-card');
      await select.updateComplete;
      if (!select.shadowRoot.adoptedStyleSheets.includes(sheet)) {
        select.shadowRoot.adoptedStyleSheets = [...select.shadowRoot.adoptedStyleSheets, sheet];
      }
      const heading = select.shadowRoot.querySelector('#extension-dialog-heading');
      const card = select.shadowRoot.querySelector('.open-card');
      const options = [...select.shadowRoot.querySelectorAll('.option-button')];
      const regularChatText = element => {
        const style = getComputedStyle(element);
        return style.fontWeight === '400' && style.fontSize === '14px' && style.textAlign === 'right';
      };
      const expectedHeading = '[Draft] Wähle einen Namen.\\n\\n--- 1. Weiter — jetzt preview ---\\nAuthored [preview] (Recommended) stays.';
      if (heading.textContent.trim() !== expectedHeading) throw Error('Vibe select must hide only generated title metadata: ' + heading.textContent);
      if (!card.querySelector('.dialog-footer .countdown')) throw Error('Vibe select must show its deadline below the choices');
      const questionText = heading.querySelector('.codeflare-question-text');
      const supportingText = heading.querySelector('.codeflare-question-support');
      if (questionText?.textContent !== '[Draft] Wähle einen Namen.'
          || getComputedStyle(questionText).fontWeight !== '400'
          || !supportingText?.textContent.includes('Authored [preview] (Recommended) stays.')
          || getComputedStyle(supportingText).fontWeight !== '400'
          || options.some(option => getComputedStyle(option).textAlign !== 'left')) {
        throw Error('Vibe select must use regular question text and left-align choice text');
      }
      const checkTimer = shadow => {
        const timer = shadow.querySelector('.dialog-footer .countdown');
        const footer = timer.parentElement;
        const actions = [...footer.querySelectorAll('button')];
        if (!actions.length || actions.some(button => timer.getBoundingClientRect().right >= button.getBoundingClientRect().left)) {
          throw Error('The active countdown must sit to the left of the questionnaire actions');
        }
      };
      checkTimer(select.shadowRoot);
      if (options.map(button => button.textContent.trim()).join('|') !== '1. Weiter — jetzt — Keep [draft] (private).|2. Anders — Try another name.\\n\\nUse a short name.|3. Eigene Antwort') {
        throw Error('Vibe select must hide the marker without altering other choice text');
      }
      for (const [width, accent] of [[390, '#B8CC06'], [1280, '#00baff']]) {
        view.style.width = width + 'px';
        view.style.setProperty('--codeflare-prompt-focus', accent);
        await frame();
        const fill = getComputedStyle(card).backgroundColor;
        const shade = getComputedStyle(options[0]).backgroundColor;
        const paint = (...colors) => {
          canvas.clearRect(0, 0, 1, 1);
          for (const color of colors) { canvas.fillStyle = color; canvas.fillRect(0, 0, 1, 1); }
          return [...canvas.getImageData(0, 0, 1, 1).data].slice(0, 3);
        };
        checkQuestionEdge(card);
        const cardPaint = paint('#181818', fill);
        const choicePaint = paint('#181818', fill, shade);
        if (rgba(fill) !== rgba('#00baff30') || choicePaint.some((value, i) => value >= cardPaint[i])
            || rgba(getComputedStyle(card).borderRightColor) !== rgba(accent)
            || options.some(button => button.scrollWidth > button.clientWidth + 1)) {
          throw Error('Vibe choices must fit at ' + width + 'px with the user tint, darker choices and current accent');
        }
      }
      const reference = '[Draft] Wähle einen Namen.\\n\\n1. Weiter — jetzt — Keep [draft] (private).\\n2. Anders — Try another name.\\n\\nUse a short name.';
      for (const [kind, suffix] of [['custom', ''], ['multi', '\\n\\nGib die Nummern ein.']]) {
        view.pendingDialogs = [produced[kind]];
        await view.updateComplete;
        const custom = viewport.querySelector('extension-dialog-card.open-dialog-card');
        await custom.updateComplete;
        if (!custom.shadowRoot.adoptedStyleSheets.includes(sheet)) custom.shadowRoot.adoptedStyleSheets = [...custom.shadowRoot.adoptedStyleSheets, sheet];
        const customTitle = custom.shadowRoot.querySelector('#extension-dialog-heading');
        const customField = custom.shadowRoot.querySelector('.dialog-input');
        customField.focus();
        checkQuestionEdge(custom.shadowRoot.querySelector('.open-card'));
        if (kind === 'custom') {
          const questionText = customTitle.querySelector('.codeflare-question-text');
          const choices = custom.shadowRoot.querySelector('.codeflare-question-references');
          if (questionText?.textContent !== '[Draft] Wähle einen Namen.'
              || getComputedStyle(questionText).fontWeight !== '400'
              || !choices?.textContent.includes('1. Weiter — jetzt — Keep [draft] (private).')
              || choices?.children.length !== 2
              || choices.lastElementChild.textContent !== '2. Anders — Try another name.\\n\\nUse a short name.'
              || choices.querySelector('button, a, input, [tabindex]')) {
            throw Error('Custom answer must preserve readable, non-interactive references below the question');
          }
        } else {
          const support = customTitle.querySelector('.codeflare-question-support');
          if (customTitle.textContent !== reference + suffix
              || customTitle.querySelector('.codeflare-question-text')?.textContent !== '[Draft] Wähle einen Namen.'
              || !support?.textContent.includes('Gib die Nummern ein.') || getComputedStyle(support).fontWeight !== '400') {
            throw Error('Multi-select must preserve regular-weight options and instructions below the question');
          }
        }
        if (!custom.shadowRoot.querySelector('.dialog-footer .countdown')) throw Error(kind + ' input must show its deadline below the field');
        checkTimer(custom.shadowRoot);
        if (!regularChatText(customField) || rgba(getComputedStyle(customField).borderRightColor) !== rgba('#00baff')) {
          throw Error(kind + ' input must use the chat type and focused accent');
        }
      }
      const target = 'codeflare-inference-mesh:dependabot/github_actions/develop/github/codeql-action/init-4.39.4';
      const reviewTitle = ${JSON.stringify(reviewConsentTitle)};
      for (const [id, path, title, labels, styled] of [
        ['review-consent', '/api/pi-web/questionnaire-fixture/', reviewTitle, ['Mark review complete', 'Launch review'], true],
        ['review-recovery', '/api/pi-web/questionnaire-fixture/', reviewTitle, ['Launch review'], true],
        ['ordinary-select', '/api/pi-web/questionnaire-fixture/', 'Choose an action', ['Mark review complete', 'Launch review'], false],
        ['standalone-review', '/', reviewTitle, ['Mark review complete', 'Launch review'], false],
      ]) {
        history.replaceState(null, '', path);
        view.style.width = '390px';
        view.pendingDialogs = [{ dialogId: id, kind: 'select', title, options: labels, timeoutAt: dialog.timeoutAt }];
        await view.updateComplete;
        const consent = viewport.querySelector('extension-dialog-card.open-dialog-card');
        await consent.updateComplete;
        applyTheme(consent);
        const shadow = consent.shadowRoot;
        if (!shadow.adoptedStyleSheets.includes(sheet)) shadow.adoptedStyleSheets = [...shadow.adoptedStyleSheets, sheet];
        const surface = shadow.querySelector('.open-card');
        const choices = [...shadow.querySelectorAll('.option-button')];
        if (choices.map(button => button.textContent.trim()).join('|') !== labels.join('|')) {
          throw Error(id + ' changed the available consent actions');
        }
        if (!styled) {
          if (shadow.querySelector('.codeflare-question-text, .dialog-footer .countdown')) throw Error(id + ' must keep its stock presentation');
          continue;
        }
        const prompt = shadow.querySelector('.codeflare-question-text');
        const context = shadow.querySelector('.codeflare-question-support');
        const style = getComputedStyle(surface);
        checkQuestionEdge(surface);
        if (prompt?.textContent !== 'How should Pi handle the missing review?' || !context?.textContent.includes(target)
            || !context.textContent.includes('Reason: no saved completion.') || Number(getComputedStyle(prompt).fontWeight) < 700
            || getComputedStyle(context).fontWeight !== '400' || style.textAlign !== 'right'
            || choices.some(button => getComputedStyle(button).textAlign !== 'left') || surface.scrollWidth > surface.clientWidth) {
          throw Error(id + ' must use the shared questionnaire styling and keep the exact review context readable');
        }
        checkTimer(shadow);
        view.style.width = '1280px';
        await frame();
        const reviewHeading = prompt.parentElement;
        const headingRight = reviewHeading.getBoundingClientRect().right;
        const choiceRight = choices[0].getBoundingClientRect().right;
        if (getComputedStyle(reviewHeading).textAlign !== 'right' || Math.abs(headingRight - choiceRight) > 2) {
          throw Error(id + ' heading must reach the right-aligned choice column in a wide pane');
        }
      }
    } finally {
      view.remove();
      history.replaceState(null, '', url);
    }
  }
  checkpoint('questionnaire layout');
  await verifyQuestionnaireInputLayout();
  async function verifyQuestionnaireEntrance() {
    const url = location.href;
    history.replaceState(null, '', '/api/pi-web/questionnaire-fixture/');
    const question = document.body.appendChild(document.createElement('extension-dialog-card'));
    try {
      const managed = ${JSON.stringify(questionnaireDialogs).replaceAll('<', '\\u003c')};
      for (const dialog of [managed.select, managed.custom]) {
        question.dialog = dialog;
        await question.updateComplete;
        const shadow = question.shadowRoot;
        shadow.adoptedStyleSheets = [...shadow.adoptedStyleSheets, sheet];
        const card = shadow.querySelector('.open-card');
        if (!card || card.getAnimations({ subtree: true }).some(a => a.effect.getKeyframes().some(k => k.opacity || k.height))) {
          throw Error('A managed questionnaire must be immediately visible, without a fade or size animation');
        }
        const control = shadow.querySelector(dialog.kind === 'input' ? 'input[name="dialog-answer"]' : '.option-button');
        if (!control) throw Error('Missing questionnaire control');
        for (let element = control; element; element = element.parentElement) {
          if (getComputedStyle(element).opacity !== '1') throw Error('The active control must be legible from first paint');
        }
      }
    } finally { question.remove(); history.replaceState(null, '', url); }
  }
  await verifyQuestionnaireEntrance();
  async function verifyManualAnswerHandoff() {
    const url = location.href;
    const view = document.body.appendChild(document.createElement('chat-view'));
    view.style.cssText = 'width: 360px; height: 380px';
    const previewLabel = 'Candidate\\nwith details';
    const options = Array.from({ length: 7 }, (_, i) => (i + 1) + '. ' + (i === 0 ? previewLabel : 'Choice ' + i) + ' — Details');
    const other = '8. Type something.';
    const question = 'Choose a candidate\\n\\n--- 1. Details in the question ---';
    const choices = { dialogId: 'handoff-choices', kind: 'select',
      title: question + '\\n\\n--- 1. ' + previewLabel + ' preview ---\\nPreview details', options: [...options, other] };
    const retained = { dialog: { ...choices, dialogId: 'earlier-choices' }, reason: 'answered', answer: options[0] };
    try {
      view.closedDialogs = [retained];
      view.pendingDialogs = [choices];
      await view.updateComplete;
      const scroller = view.shadowRoot.querySelector('.chat');
      const history = document.createElement('div');
      history.style.height = '600px';
      scroller.prepend(history);
      const open = () => scroller.querySelector('extension-dialog-card.open-dialog-card');
      await open().updateComplete;
      const expanded = scroller.scrollHeight;
      const sizeAnimation = () => scroller.getAnimations({ subtree: true }).find(animation =>
        animation.effect?.getKeyframes().some(frame => frame.height));
      const sample = async (from, direction, label) => {
        await view.updateComplete;
        await Promise.all([...scroller.querySelectorAll('extension-dialog-card')].map(card => card.updateComplete));
        const to = scroller.scrollHeight;
        if (sizeAnimation() || direction * (to - from) < 8) throw Error(label + ' must replace the card immediately: ' + [from, to]);
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        if (sizeAnimation() || Math.abs(scroller.scrollHeight - to) > 1) throw Error(label + ' must settle without another resize');
        return to;
      };
      const summary = { dialog: choices, reason: 'answered', answer: other };
      view.closedDialogs = [retained, summary];
      view.pendingDialogs = [];
      const summarized = await sample(expanded, -1, 'Closing choices');
      view.pendingDialogs = [{ dialogId: 'handoff-input', kind: 'input', title: [question, options.join('\\n'), 'Type your answer:'].join('\\n\\n') }];
      await view.updateComplete;
      await open().updateComplete;
      const input = open().shadowRoot.querySelector('input[name="dialog-answer"]');
      input.focus({ preventScroll: true });
      if (open().shadowRoot.activeElement !== input) throw Error('Manual answer must accept focus during the handoff');
      await sample(summarized, 1, 'Opening manual answer');
      const freshChoices = { ...choices, dialogId: 'unrelated-predecessor' };
      view.pendingDialogs = [freshChoices];
      await view.updateComplete;
      await open().updateComplete;
      const freshExpanded = scroller.scrollHeight;
      view.closedDialogs = [retained, { ...summary, dialog: freshChoices }];
      view.pendingDialogs = [];
      await sample(freshExpanded, -1, 'Closing fresh choices before unrelated input');
      const jumpEnd = view.shadowRoot.querySelector('.chat-jumps button:last-of-type');
      jumpEnd.click();
      await view.updateComplete;
      if (!jumpEnd.classList.contains('following')) throw Error('Expected stock live-tail following before unrelated input');
      view.pendingDialogs = [{ dialogId: 'unrelated', kind: 'input', title: 'Unrelated input ' + 'long text '.repeat(180) }];
      await view.updateComplete;
      await open().updateComplete;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      if (open().offsetHeight <= scroller.clientHeight) throw Error('Unrelated input must be taller than the viewport');
      if (Math.abs(open().getBoundingClientRect().top - scroller.getBoundingClientRect().top) > 2) {
        throw Error('An unrelated tall input must retain stock reveal at its heading');
      }

      view.pendingDialogs = [choices];
      await view.updateComplete;
      await open().updateComplete;
      view.closedDialogs = [retained, summary];
      view.pendingDialogs = [];
      await view.updateComplete;
      await Promise.all([...scroller.querySelectorAll('extension-dialog-card')].map(card => card.updateComplete));
      const beforeDismiss = scroller.scrollHeight;
      view.closedDialogs = [summary];
      const settled = await sample(beforeDismiss, -1, 'Dismissing an earlier summary');
      if (settled >= summarized - 8) throw Error('Handoff must settle without the dismissed summary');

      window.history.replaceState(null, '', '/api/pi-web/questionnaire-fixture/');
      const managed = ${JSON.stringify(questionnaireDialogs).replaceAll('<', '\\u003c')};
      view.onDismissClosedDialog = id => { view.closedDialogs = view.closedDialogs.filter(row => row.dialog.dialogId !== id); };
      view.closedDialogs = [];
      view.status = { isStreaming: true };
      view.setAttribute('data-codeflare-embedded-vibe', '');
      view.style.setProperty('--codeflare-prompt-focus', '#00baff');
      view.shadowRoot.adoptedStyleSheets = [...view.shadowRoot.adoptedStyleSheets, theme, sheet];
      const stop = observeHistoryPosition(view.shadowRoot);
      const frame = () => new Promise(requestAnimationFrame);
      const present = async dialog => {
        view.pendingDialogs = [dialog];
        await view.updateComplete;
        const card = open();
        await card.updateComplete;
        if (!card.shadowRoot.adoptedStyleSheets.includes(sheet)) card.shadowRoot.adoptedStyleSheets = [...card.shadowRoot.adoptedStyleSheets, sheet];
        return card;
      };
      try {
        const long = { ...managed.select, dialogId: 'long-select', options: Array.from({ length: 14 }, (_, i) =>
          String(i + 1) + '. A long choice that wraps at phone width ' + i) };
        view.jumpToEnd();
        const tall = await present(long);
        await frame(); await frame();
        const choicesPanel = tall.shadowRoot.querySelector('.open-card');
        const buttons = choicesPanel.querySelectorAll('.option-button');
        const heading = choicesPanel.querySelector('h2');
        const visible = element => {
          const box = element.getBoundingClientRect();
          const bounds = scroller.getBoundingClientRect();
          return box.height > 0 && box.top >= bounds.top - 1 && box.bottom <= bounds.bottom + 1;
        };
        if (!view.followingLive || !visible(heading) || choicesPanel.scrollHeight <= choicesPanel.clientHeight) {
          throw Error('A tall managed select must open at its heading without taking over transcript scrolling');
        }
        const stationary = scroller.scrollTop;
        choicesPanel.scrollTop = choicesPanel.scrollHeight;
        await frame();
        buttons[buttons.length - 1].dispatchEvent(new WheelEvent('wheel', { deltaY: -10, bubbles: true, composed: true }));
        await frame();
        if (!visible(buttons[buttons.length - 1]) || !visible(choicesPanel.querySelector('.dialog-footer'))
            || scroller.scrollTop !== stationary || !view.followingLive) throw Error('Scrolling choices lost the live edge or hid the final action');
        // An upward gesture from the first option must reach Chat's native
        // scroll intent handler. Synthetic events have no default scroll.
        choicesPanel.scrollTop = 0;
        buttons[0].dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true, composed: true }));
        if (view.followingLive || getComputedStyle(choicesPanel).overscrollBehaviorY !== 'auto') {
          throw Error('A questionnaire at its top edge trapped the transcript');
        }
        scroller.scrollTop -= 90;
        await frame(); await frame();
        if (scroller.scrollTop >= stationary || open() !== tall) throw Error('Cannot read history with the same question open');
        view.jumpToEnd();
        await frame();
        choicesPanel.scrollTop = choicesPanel.scrollHeight;
        const next = await present({ ...long, dialogId: 'next-select' });
        await frame();
        if (!visible(next.shadowRoot.querySelector('h2'))) throw Error('The next question inherited the last scroll offset');
        for (const following of [true, false]) {
          view.jumpToEnd();
          const select = await present(managed.select);
          await frame(); await frame();
          if (!following) {
            scroller.dispatchEvent(new WheelEvent('wheel', { deltaY: -120 }));
            scroller.scrollTop -= 80;
            await frame();
          }
          const edge = () => history.getBoundingClientRect().bottom - scroller.getBoundingClientRect().top;
          const before = edge();
          const border = getComputedStyle(select.shadowRoot.querySelector('.open-card')).borderRight;
          if (view.followingLive !== following || before >= scroller.clientHeight) throw Error('Expected to be near the live question');
          view.closedDialogs = [{ dialog: managed.select, reason: 'answered', answer: managed.select.options.at(-1) }];
          view.pendingDialogs = [];
          await view.updateComplete;
          for (let i = 0; i < 4; i++) {
            await frame();
            const pending = scroller.querySelector('.codeflare-question-handoff');
            if (!pending || getComputedStyle(pending).borderRight !== border) throw Error('Question accent changed during handoff');
            if (select.isConnected || scroller.querySelector('.closed-dialog-card') || view.closedDialogs.length
                || Math.abs(edge() - before) > 1 || view.followingLive !== following) {
              throw Error('Question handoff moved the transcript before the next response: ' + [following, i, before, edge()]);
            }
          }
          const custom = await present(managed.custom);
          const input = custom.shadowRoot.querySelector('input[name="dialog-answer"]');
          input.focus({ preventScroll: true });
          for (let i = 0; i < 3; i++) {
            await frame();
            const gap = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
            const expected = Math.max(before, scroller.clientHeight - custom.offsetHeight - 14);
            if (Math.abs(following ? gap : edge() - expected) > 1 || custom.shadowRoot.activeElement !== input
                || view.followingLive !== following || sizeAnimation()) throw Error('Custom answer displaced the reader or lost focus');
          }
        }
      } finally { stop(); }
    } finally {
      view.remove();
      history.replaceState(null, '', url);
    }
  }
  await verifyManualAnswerHandoff();
  const verifyPreviewSurfaces = async () => {
    const gallery = document.body.appendChild(document.createElement('pi-web-image-gallery-dialog'));
    await gallery.updateComplete;
    applyTheme(gallery);
    gallery.show([{ src: 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', alt: 'Preview fixture' }]);
    await gallery.updateComplete;
    const preview = gallery.shadowRoot.querySelector('dialog.image-zoom');
    checkPopupSurface('Image preview', preview, preview.querySelector('img'), 'rgba(24, 24, 24, 0.9)');
    gallery.remove();
    const { defineFilesCustomElements } = await import('/pi-web-plugins/files/pi-web-plugin.js');
    defineFilesCustomElements();
    const viewer = document.body.appendChild(document.createElement('pi-web-files-viewer'));
    await viewer.updateComplete;
    applyTheme(viewer);
    if (getComputedStyle(viewer).backgroundColor !== 'rgba(24, 24, 24, 0.9)' || getComputedStyle(viewer).opacity !== '1') {
      throw Error('File preview needs a 90%-opaque background without fading its contents');
    }
    viewer.remove();
  };
  await verifyPreviewSurfaces();
  async function verifyPrivateInputField() {
    const { default: privateInputPlugin } = await import('/pi-web-plugins/private-input/pi-web-plugin.js');
    privateInputPlugin.activate({ html() {} });
    const form = document.body.appendChild(document.createElement('pi-web-private-input'));
    form.style.setProperty('--pi-bg', '#18181833');
    form.style.setProperty('--pi-text', '#ffffff');
    const record = { requestId: crypto.randomUUID(), sessionId: 'private-fixture', status: 'waiting',
      destination: '/fixture/secret.txt', purpose: 'Synthetic fixture' };
    form.stylesIntegration = { registerRoot(root) {
      root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
      return () => { root.adoptedStyleSheets = root.adoptedStyleSheets.filter(item => item !== sheet); };
    } };
    form.context = { entry: { details: { privateInput: record } }, signal: new AbortController().signal,
      scope: { sessionId: record.sessionId, projectId: 'fixture', workspaceId: 'fixture' },
      backend: { forScope: () => ({ request: async () => ({ record }) }) } };
    await form.updateComplete;
    const formRoot = form.shadowRoot;
    for (let frame = 0; frame < 20 && !formRoot.querySelector('#secret-single-line:enabled'); frame++) await new Promise(requestAnimationFrame);
    const single = formRoot.querySelector('#secret-single-line:enabled');
    const textarea = formRoot.querySelector('#secret-multiline');
    if (!single || single.type !== 'password') throw Error('Private input must start masked');
    single.value = 'synthetic-only';
    formRoot.querySelector('button[aria-label="Show secret"]').click();
    await form.updateComplete;
    if (single.type !== 'text' || single.value !== 'synthetic-only') throw Error('Show must reveal the same synthetic value');
    formRoot.querySelector('button[aria-label="Hide secret"]').click();
    await form.updateComplete;
    if (single.type !== 'password' || single.value !== 'synthetic-only') throw Error('Hide must preserve the masked value');
    formRoot.querySelector('button[aria-label="Show secret"]').click();
    await form.updateComplete;
    if (single.type !== 'text') throw Error('Show must reveal the value before switching formats');
    formRoot.querySelector('.format-toggle').click();
    await form.updateComplete;
    if (textarea.hidden || getComputedStyle(textarea).webkitTextSecurity !== 'disc' || textarea.value !== 'synthetic-only') throw Error('Multiline input must be remasked when switching format');
    formRoot.querySelector('button[aria-label="Show secret"]').click();
    await form.updateComplete;
    if (getComputedStyle(textarea).webkitTextSecurity !== 'none') throw Error('Show must reveal multiline input');
    formRoot.querySelector('button[aria-label="Hide secret"]').click();
    await form.updateComplete;
    if (getComputedStyle(textarea).webkitTextSecurity !== 'disc' || textarea.value !== 'synthetic-only') throw Error('Hide must preserve the masked multiline value');
    const pixel = document.createElement('canvas').getContext('2d');
    const alpha = color => {
      pixel.clearRect(0, 0, 1, 1);
      pixel.fillStyle = color;
      pixel.fillRect(0, 0, 1, 1);
      return pixel.getImageData(0, 0, 1, 1).data[3];
    };
    for (const field of [single, textarea]) {
      const style = getComputedStyle(field);
      if (Math.abs(alpha(style.backgroundColor) - 229.5) > 0.5 || alpha(style.color) !== 255 || style.opacity !== '1') {
        throw Error('Only the Secret field background may be 10% transparent');
      }
    }
    if (getComputedStyle(formRoot.querySelector('button[aria-label="Show secret"]')).opacity !== '1') {
      throw Error('The Secret field controls must stay opaque');
    }
    form.remove();
    // A replayed waiting entry can arrive before its saved outcome. Observe
    // the whole status round trip, not just the final settled DOM.
    const priorUrl = location.href;
    history.replaceState(null, '', '/api/pi-web/private-history-fixture/');
    try {
      for (const delivered of [true, false]) {
        const replay = document.body.appendChild(document.createElement('pi-web-private-input'));
        await replay.updateComplete;
        const response = Promise.withResolvers();
        const operations = [];
        replay.context = { ...form.context, signal: new AbortController().signal,
          backend: { forScope: () => ({ request: operation => { operations.push(operation); return response.promise; } }) } };
        await replay.updateComplete;
        await new Promise(requestAnimationFrame);
        if (replay.shadowRoot.querySelector('section')) throw Error('Stale Private input flashed before status');
        response.resolve({ record: { ...record, status: 'saved' }, delivered });
        await new Promise(requestAnimationFrame);
        const root = replay.shadowRoot;
        if (operations.join() !== 'status' || root.querySelector('.secret') || (delivered
            ? root.querySelector('section') : !root.textContent.includes('Notify agent'))) {
          throw Error('Replayed Private input must stay closed or offer notification recovery only');
        }
        replay.remove();
      }
    } finally { history.replaceState(null, '', priorUrl); }
  }
  checkpoint('private input');
  await verifyPrivateInputField();
  const dimensions = element => [element.getBoundingClientRect().width, element.getBoundingClientRect().height];
  const verifySize = (target, reference) => {
    const [width, height] = dimensions(target);
    const [expectedWidth, expectedHeight] = dimensions(reference);
    if (!width || !height || width !== expectedWidth || height !== expectedHeight) {
      throw Error('Attach files must match Send and Stop button and icon sizes: ' + [width, height, expectedWidth, expectedHeight]);
    }
  };
  if (!dimensions(editor.querySelector('.editor-chat-navigation'))[0]) throw Error('stock composer jumps missing');
  const prompt = editor.querySelector('.markdown-editor');
  editor.activeElement?.blur();
  const restingBorder = getComputedStyle(prompt).borderColor;
  function verifyInitialComposerSizing() {
    assertTextSize(editor.querySelector('.markdown-editor .cm-editor'), 'initial composer before plugin styles');
    assertTextSize(editor.querySelector('.select-model'), 'initial model selector before plugin styles');
  }
  verifyInitialComposerSizing();
  editor.adoptedStyleSheets = [...editor.adoptedStyleSheets, sheet];
  for (const selector of ['.cm-content[data-empty][data-placeholder]', '.select-model']) {
    assertTextSize(editor.querySelector(selector), 'composer ' + selector);
  }
  for (const scale of [0.8, 0.9, 1.2]) {
    document.documentElement.style.setProperty('--codeflare-ui-scale', String(scale));
    for (const node of [root.querySelector('article.msg.user'), root.querySelector('article.msg.assistant'),
      editor.querySelector('.markdown-editor .cm-editor'), editor.querySelector('.select-model')]) {
      if (Math.abs(parseFloat(getComputedStyle(node).fontSize) - 14 * scale) > 0.01) throw Error('Incorrect Vibe scale on ' + node.className);
    }
  }
  document.documentElement.style.removeProperty('--codeflare-ui-scale');
  composer.isCompacting = true;
  await composer.updateComplete;
  assertTextSize(editor.querySelector('footer[data-compacting="true"] .mode-hint'), 'composer compaction hint');
  composer.isCompacting = false;
  const view = composer.view;
  view.dispatch({ changes: { from: 0, insert: '!pwd' } });
  await composer.updateComplete;
  assertTextSize(editor.querySelector('footer[data-mode="shell"] .mode-hint'), 'composer shell hint');
  view.dispatch({ changes: { from: 0, to: view.state.doc.length } });
  await composer.updateComplete;
  composer.attachments = [{ id: 'fixture-file', kind: 'file', name: 'notes.txt', mimeType: 'text/plain', data: 'eA==', size: 1 }];
  composer.attachmentError = 'Fixture read failure';
  composer.chipError = { kind: 'retry' };
  await composer.updateComplete;
  const filename = editor.querySelector('.attachment-file-name');
  assertTextSize(filename, 'attachment filename');
  const fileBadge = editor.querySelector('.attachment-file-preview');
  if (!fileBadge?.checkVisibility() || fileBadge.getBoundingClientRect().bottom > filename.getBoundingClientRect().top) {
    throw Error('The file-type badge must be visible above the 14px attachment filename without overlap');
  }
  assertTextSize(editor.querySelector('.attachment-error'), 'attachment error');
  assertTextSize(editor.querySelector('.chip-error'), 'prompt-chip error');
  composer.attachments = [];
  composer.attachmentError = undefined;
  composer.chipError = undefined;
  await composer.updateComplete;
  const notices = document.body.appendChild(document.createElement('session-notices-panel'));
  notices.status = { ...typeStatus, warnings: [{ severity: 'warning', message: 'Fixture notice', source: 'Pi', path: '/fixture/file' }] };
  await notices.updateComplete;
  const noticeRoot = notices.shadowRoot;
  noticeRoot.adoptedStyleSheets = [...noticeRoot.adoptedStyleSheets, sheet];
  assertTextSize(noticeRoot.querySelector('.session-warning-source'), 'session notice source');
  assertTextSize(noticeRoot.querySelector('.session-warning-path'), 'session notice path');
  notices.remove();
  checkpoint('composer focus');
  await verifyVibeComposerFocus();
  async function verifyVibeComposerFocus() {
    const user = getComputedStyle(root.querySelector('article.msg.user'));
    const agent = getComputedStyle(root.querySelector('article.msg.assistant'));
    const checkOutline = (accent, focused) => {
      const style = getComputedStyle(prompt.closest('.editor-input'), '::after');
      if (prompt.matches(':focus-within') !== focused || style.outlineColor !== accent || style.outlineWidth !== '2px'
          || style.outlineStyle === 'none' || getComputedStyle(prompt).borderColor !== restingBorder) {
        throw Error('Vibe composer must retain its 2px selected-accent outline and unchanged border with focus=' + focused);
      }
      if (user.borderRightWidth !== style.outlineWidth || agent.borderLeftWidth !== style.outlineWidth) {
        throw Error('Both Vibe history edges must match the prompt outline');
      }
    };
    try {
      for (const [mode, draft] of [['text', ''], ['shell', '! echo fixture']]) {
        composer.replaceText(draft);
        await composer.updateComplete;
        if (!editor.querySelector('footer[data-mode=' + mode + ']')) throw Error('Missing composer mode: ' + mode);
        for (const accent of ['rgb(0, 186, 255)', 'rgb(255, 120, 0)']) {
          document.documentElement.style.setProperty('--codeflare-prompt-focus', accent);
          checkOutline(accent, false);
          const input = editor.querySelector('.cm-editor');
          const restingBackground = getComputedStyle(input).backgroundColor;
          composer.focusInput();
          checkOutline(accent, true);
          const focusedBackground = getComputedStyle(input).backgroundColor;
          const shellTint = () => {
            const swatch = editor.appendChild(document.createElement('span'));
            swatch.style.backgroundColor = 'color-mix(in srgb, var(--pi-text) 6%, var(--pi-success-bg))';
            const tint = getComputedStyle(swatch).backgroundColor;
            swatch.remove();
            return tint;
          };
          if (focusedBackground === restingBackground || (mode === 'shell'
              && (restingBackground !== 'rgb(28, 36, 30)' || focusedBackground !== shellTint()))) {
            throw Error('Focus must remain visible and preserve the shell tint in ' + mode + ' mode');
          }
          editor.activeElement?.blur();
          checkOutline(accent, false);
          if (getComputedStyle(input).backgroundColor !== restingBackground) throw Error('Blur must restore the resting surface');
        }
      }
    } finally {
      document.documentElement.style.removeProperty('--codeflare-prompt-focus');
      composer.replaceText('');
      await composer.updateComplete;
    }
  }
  const jumps = editor.querySelector('.editor-chat-navigation');
  jumps.querySelector('button').focus();
  if (dimensions(jumps).some(Boolean) || editor.activeElement === jumps.querySelector('button')) throw Error('composer jumps must not render or take focus');
  for (const selector of ['.send-button', '.stop-button']) {
    const action = editor.querySelector(selector);
    verifySize(attach, action);
    verifySize(attach.querySelector('svg'), action.querySelector('svg'));
  }
  for (const [tag, action, navigation] of [
    ['app-context-bar', 'button.context-action-button:not([data-navigation-trigger])', '[data-navigation-trigger]'],
    ['app-navigation-panel', 'button.actions-button', 'header .panel-toggle'],
  ]) {
    const bar = document.body.appendChild(document.createElement(tag));
    if (tag === 'app-navigation-panel') {
      bar.style.inlineSize = '320px';
      bar.onTogglePanel = () => {};
      bar.canStartSession = true;
    }
    bar.onShowActions = () => {};
    bar.onShowNavigation = () => {};
    bar.refreshControl = document.createElement('app-refresh-control');
    await bar.updateComplete;
    const scope = bar.shadowRoot;
    const targets = [scope.querySelector(action), scope.querySelector('app-refresh-control')];
    const visible = node => node && node.getBoundingClientRect().width > 0 && node.getBoundingClientRect().height > 0;
    if (!targets.every(visible)) throw Error(tag + ': stock controls missing');
    scope.adoptedStyleSheets = [...scope.adoptedStyleSheets, sheet];
    if (targets.some(visible)) throw Error(tag + ': Actions and Refresh must be completely hidden');
    const trigger = scope.querySelector(navigation);
    if (tag === 'app-context-bar') {
      trigger?.focus();
      if (!trigger || visible(trigger) || scope.activeElement === trigger) throw Error(tag + ': stock menu must not render or take focus');
    } else if (!visible(trigger)) throw Error(tag + ': sidebar toggle must remain available');
    const hidden = tag === 'app-navigation-panel'
      ? [...scope.querySelectorAll('header machine-switcher, project-list, navigation-section-resize-handle')]
      : [...scope.querySelectorAll('.context-item')].slice(0, -1);
    if (!hidden.length || hidden.some(visible)) throw Error(tag + ': redundant workspace identity and project controls must be hidden');
    const sessions = tag === 'app-navigation-panel'
      ? scope.querySelector('session-list')
      : scope.querySelector('.context-item:last-child button');
    await sessions?.updateComplete;
    if (!visible(sessions) || tag === 'app-navigation-panel' && !visible(sessions.shadowRoot.querySelector('.start-session-button:not(:disabled)'))) {
      throw Error(tag + ': Sessions and its available + control must remain visible');
    }
  }
  const tabs = document.body.appendChild(document.createElement('app-mobile-main-tabs'));
  tabs.tabs = [{ id: 'chat', label: 'Chat' }, { id: 'files:workspace.files', label: 'Files' }];
  tabs.onShowNavigation = () => {};
  await tabs.updateComplete;
  const tabsRoot = tabs.shadowRoot;
  tabsRoot.adoptedStyleSheets = [...tabsRoot.adoptedStyleSheets, sheet];
  async function verifyMobileTabSelection() {
    for (const [id, title] of [['chat', 'Chat'], ['files:workspace.files', 'Files']]) {
      tabs.selectedTab = id;
      await tabs.updateComplete;
      const selected = tabsRoot.querySelector('[title="' + title + '"][aria-pressed="true"]');
      const other = tabsRoot.querySelector('.ui-tab[aria-pressed="false"]');
      if (!dimensions(selected)[0] || !dimensions(other)[0]) throw Error('Both mobile tabs must remain visible');
      const style = getComputedStyle(selected);
      if (style.boxShadow !== 'none' || style.backgroundColor === getComputedStyle(other).backgroundColor) {
        throw Error(title + ': selected tab must use shading without an underline');
      }
    }
  }
  await verifyMobileTabSelection();
  const live = line('system', 'text', 'fixture live SYSTEM');
  chat.messages = [...messages, live];
  await chat.updateComplete;
  check('article.msg.system', false);
  if (root.querySelectorAll('article.msg.system').length !== 2 || !chat.messages.includes(live)) {
    throw Error('the live SYSTEM entry did not render as a hidden row');
  }
  ${presentationScript}
  // Use the real workspace styles with the outer header and Chat shell boxes.
  for (const width of [360, 390, 432, 640, 641, 660, 797, 820, 1023, 1024, 1440]) {
    checkpoint('workspace width ' + width);
    const viewport = document.createElement('iframe');
    viewport.style.cssText = 'position:fixed;left:-3000px;top:0;border:0;width:' + width + 'px;height:844px';
    viewport.srcdoc = ${JSON.stringify(compactCloneFixture).replaceAll('<', '\\u003c')};
    await new Promise(resolve => {
      viewport.addEventListener('load', resolve, { once: true });
      document.body.appendChild(viewport);
    });
    const doc = viewport.contentDocument;
    const header = doc.querySelector('header');
    const middle = doc.querySelector('.layout-middle');
    const frame = doc.querySelector('.pi-web-chat__frame');
    const workspace = middle.parentElement;
    const compactHeader = header.getBoundingClientRect();
    const compactFrame = frame.getBoundingClientRect();
    const compactOutline = doc.defaultView.getComputedStyle(frame).outlineStyle;
    if (width <= 640) {
      const paint = doc.defaultView.getComputedStyle(frame);
      if (frame.clientLeft !== 1 || frame.contentWindow.innerWidth !== width - 2 || paint.borderRightWidth !== '1px'
          || paint.borderLeftColor !== paint.outlineColor || paint.borderRightColor !== paint.outlineColor) {
        throw Error(width + ': compact Chat must reserve matching gray edges outside the focused composer');
      }
    }
    if (width <= 600) {
      const clone = doc.querySelector('.repository-restore-notice').getBoundingClientRect();
      if (clone.top - compactHeader.bottom !== 8 || clone.height <= 0 || clone.bottom >= compactFrame.top || clone.width < width / 2) {
        throw Error(width + ': clone progress must appear directly below the header, outside centered compact Chat');
      }
      viewport.style.height = '360px';
      (${checkShortCloneClearance.toString()})(doc, width, 360);
      viewport.style.height = '844px';
    }
    workspace.style.removeProperty('--chat-compact-height');
    workspace.removeAttribute('data-chat-compact');
    const fullHeader = header.getBoundingClientRect();
    const fullFrame = frame.getBoundingClientRect();
    const innerWidth = frame.contentWindow.innerWidth;
    if (width > 640) {
      workspace.classList.replace('layout-workspace--framed', 'layout-workspace--full');
      for (const inset of [0, 320, 0]) {
        workspace.style.setProperty('--workspace-keyboard-inset', inset + 'px');
        if (inset) workspace.setAttribute('data-workspace-keyboard', 'open');
        else workspace.removeAttribute('data-workspace-keyboard');
        const head = header.getBoundingClientRect(), chat = frame.getBoundingClientRect();
        if (head.left || head.top || head.right !== width || chat.left || chat.right !== width
            || chat.top !== head.bottom || chat.bottom !== 844 - inset || frame.contentWindow.innerWidth !== width) {
          throw Error(width + ': full-screen Vibe should fill the window above the keyboard once');
        }
      }
      workspace.style.removeProperty('--workspace-keyboard-inset');
      workspace.classList.replace('layout-workspace--full', 'layout-workspace--framed');
      if (frame.getBoundingClientRect().width !== fullFrame.width) throw Error(width + ': Vibe frame did not restore');
    }
    if ((width === 1440 && (fullFrame.width !== 1200 || innerWidth !== 1198)) ||
        (width === 1024 && (fullFrame.width !== 800 || innerWidth !== 798))) {
      throw Error(width + ': unexpected Pi Web frame/viewport widths: ' + fullFrame.width + '/' + innerWidth);
    }
    const aligned = (head, chat) => head.left === chat.left && head.right === chat.right;
    if (!aligned(compactHeader, compactFrame) || !aligned(fullHeader, fullFrame) || compactFrame.height !== 200 || fullFrame.height <= compactFrame.height) {
      throw Error(width + ': expected aligned compact and full Chat sizing');
    }
    if (width <= 640) {
      if (compactOutline !== 'solid' || doc.defaultView.getComputedStyle(frame).outlineStyle !== 'none' || compactFrame.width !== width || innerWidth !== width) {
        throw Error(width + ': only compact phone Chat should have an edge-to-edge outline');
      }
      if (compactHeader.top !== 0 || fullHeader.top !== 0 || fullFrame.width !== width || fullFrame.top !== fullHeader.bottom || fullFrame.bottom !== 844
        || Math.abs(compactFrame.top - (844 + compactHeader.bottom - compactFrame.height) / 2) > 1) {
        throw Error(width + ': mobile header must stay at the top while compact Chat centers in the space below');
      }
    } else if ([ [compactHeader, compactFrame], [fullHeader, fullFrame] ].some(([head, chat]) =>
      head.top <= 0 || head.bottom !== chat.top || Math.abs(head.top + chat.bottom - 844) > 1)) {
      throw Error(width + ': above the phone breakpoint the header must stay with the centered frame');
    }
    if (width <= 640) verifyPhoneChatDock();
    // REQ-AGENT-287 AC5: phone Chat reserves the inset inside the compact cap.
    function verifyPhoneChatDock() {
      const active = doc.createElement('div');
      active.className = 'pi-web-chat pi-web-chat--active';
      const region = doc.createElement('section');
      region.className = 'pi-web-chat';
      middle.append(active);
      active.append(region);
      region.append(frame);
      workspace.setAttribute('data-chat-compact', '');
      for (const inset of [300, 345, 0, 240, 0]) {
        workspace.style.setProperty('--chat-compact-height', 200 + inset + 'px');
        region.style.marginBlockEnd = inset + 'px';
        region.toggleAttribute('data-chat-keyboard', inset > 0);
        const box = frame.getBoundingClientRect();
        if (box.height !== 200 || header.getBoundingClientRect().top !== 0 ||
            Math.abs(box.bottom - (inset ? 844 - inset : compactFrame.bottom)) > 1) {
          throw Error(width + ': compact phone Chat must dock at the keyboard and recenter on close: inset=' + inset);
        }
      }
      workspace.removeAttribute('data-chat-compact');
      workspace.style.removeProperty('--chat-compact-height');
      middle.append(frame);
      active.remove();
    }
    if (width === 1024) {
      workspace.style.setProperty('--workspace-keyboard-inset', '30px');
      workspace.setAttribute('data-workspace-keyboard', 'open');
      const midwayTop = header.getBoundingClientRect().top;
      if (midwayTop <= fullHeader.top / 2 || midwayTop >= fullHeader.top) {
        throw Error('Tablet Chat must move progressively as the keyboard begins opening');
      }
      workspace.style.setProperty('--workspace-keyboard-inset', '360px');
      workspace.style.setProperty('--chat-compact-height', '200px');
      workspace.setAttribute('data-chat-compact', '');
      function verifyTabletChatDock(inset) {
        if (inset > 0) workspace.setAttribute('data-workspace-keyboard', 'open');
        else workspace.removeAttribute('data-workspace-keyboard');
        workspace.style.setProperty('--workspace-keyboard-inset', inset + 'px');
        const emptyFrame = frame.getBoundingClientRect();
        if (emptyFrame.height !== 200 || Math.abs(emptyFrame.bottom - (inset ? 844 - inset : compactFrame.bottom)) > 1 ||
          header.getBoundingClientRect().bottom !== emptyFrame.top) {
          throw Error('Compact tablet Chat and its header must dock at the keyboard and recenter on close: inset=' + inset);
        }
      }
      for (const inset of [0, 30, 280, 320, 360, 320, 280, 30, 0]) verifyTabletChatDock(inset);
      // With no valid compact measurement, use the same fit as populated Chat.
      workspace.setAttribute('data-workspace-keyboard', 'open');
      workspace.style.setProperty('--workspace-keyboard-inset', '360px');
      workspace.style.removeProperty('--chat-compact-height');
      workspace.removeAttribute('data-chat-compact');
      const fittedHeader = header.getBoundingClientRect();
      const fittedFrame = frame.getBoundingClientRect();
      if (Math.abs(fittedHeader.top - fullHeader.top / 2) > 1 || fittedHeader.bottom !== fittedFrame.top ||
        !aligned(fittedHeader, fittedFrame) || Math.abs(fittedFrame.bottom - 484) > 1) {
        throw Error('Tablet Chat must halve its top gutter and fill the area above the keyboard');
      }
      workspace.style.setProperty('--workspace-keyboard-inset', '30px');
      if (header.getBoundingClientRect().top !== midwayTop) throw Error('Tablet Chat must reverse without a stale fit');
      workspace.removeAttribute('data-workspace-keyboard');
      workspace.style.removeProperty('--workspace-keyboard-inset');
      if (frame !== doc.querySelector('.pi-web-chat__frame') || frame.getBoundingClientRect().bottom !== fullFrame.bottom) {
        throw Error('Closing the tablet keyboard must restore the same Chat frame and geometry');
      }
      viewport.style.height = '1848px';
      const cappedFrame = frame.getBoundingClientRect();
      const cappedTop = header.getBoundingClientRect().top;
      workspace.style.setProperty('--workspace-keyboard-inset', '300px');
      workspace.setAttribute('data-workspace-keyboard', 'open');
      if (cappedFrame.height !== 1200 || frame.getBoundingClientRect().height !== 1200 ||
        Math.abs(header.getBoundingClientRect().top - cappedTop / 2) > 1) {
        throw Error('Tablet keyboard fit must halve the actual gutter even when the frame height cap binds');
      }
      workspace.removeAttribute('data-workspace-keyboard');
      workspace.style.removeProperty('--workspace-keyboard-inset');
      viewport.style.height = '844px';
    }
    if (width === 390) verifyProfileDismissalLayer();
    function verifyProfileDismissalLayer() {
      // Older size-query containers also acted as fixed containing blocks and stacking contexts.
      workspace.style.contain = 'layout';
      const trigger = header.appendChild(doc.createElement('button'));
      trigger.className = 'header-user-menu';
      trigger.textContent = 'Profile';
      const portal = doc.body.appendChild(doc.createElement('div'));
      portal.innerHTML = '<div class="header-profile-dismiss-surface"></div>'
        + '<div class="header-user-dropdown header-user-dropdown--profile header-user-dropdown--sheet" style="animation:none">'
        + '<div class="header-user-profile-actions"><button>Usage</button></div></div>';
      const [outside, sheet] = portal.children;
      const background = doc.createElement('div');
      workspace.before(background);
      background.className = 'layout-auth-banner';
      background.style.cssText = 'position:fixed;inset:64px auto auto 12px';
      const backgroundButton = background.appendChild(doc.createElement('button'));
      backgroundButton.textContent = 'Background action';
      let activations = 0;
      backgroundButton.onclick = () => { activations++; };
      outside.addEventListener('click', () => {
        portal.remove();
      });
      header.style.animationDelay = '-100ms';
      header.style.animationPlayState = 'paused';
      header.classList.add('animate-fadeInUp');
      if (doc.defaultView.getComputedStyle(header).transform === 'none') {
        throw Error('Profile fixture must start during the transformed Header entry');
      }
      header.classList.remove('animate-fadeInUp');
      const sheetAction = sheet.querySelector('button');
      const hit = (element, fraction = 0.5) => {
        const box = element.getBoundingClientRect();
        return doc.elementFromPoint(box.left + box.width / 2, box.top + box.height * fraction);
      };
      for (const [label, target, expected, fraction] of [
        ['Chat frame', frame, outside, 0.25], ['open Profile toggle location', trigger, outside],
        ['sheet action', sheetAction, sheetAction], ['banner action', backgroundButton, outside],
      ]) {
        const actual = hit(target, fraction);
        if (!expected.contains(actual)) {
          throw Error('Profile hit test over ' + label + ': expected ' + expected.className + ', got ' + actual?.outerHTML.slice(0, 130));
        }
      }
      hit(backgroundButton).click();
      if (portal.isConnected || activations !== 0 || hit(backgroundButton) !== backgroundButton) {
        throw Error('A tap over a workspace action must dismiss Profile without activating that action');
      }
      const closedStyle = doc.defaultView.getComputedStyle(header);
      if (closedStyle.animationName !== 'none' || closedStyle.transform !== 'none' || closedStyle.opacity !== '1') {
        throw Error('Closing Profile must not replay Header entry');
      }
      header.style.removeProperty('animation-delay');
      header.style.removeProperty('animation-play-state');
      background.remove();
      if (!trigger.contains(hit(trigger))) throw Error('Profile toggle must be reachable again after dismissal');
      trigger.remove();
      workspace.style.removeProperty('contain');
    }
    // The shared Profile component styles must clip only the email, not grow its menu.
    const profile = doc.createElement('div');
    profile.className = 'header-user-dropdown header-user-dropdown--profile header-user-dropdown--portal' +
      (width <= 640 ? ' header-user-dropdown--sheet' : '');
    profile.style.cssText = '--space-1:4px;--space-2:8px;--space-3:12px;--text-sm:13px;--font-semibold:600;--font-mono:monospace;animation:none';
    if (width > 640) profile.style.cssText += ';width:155px;right:25vw;--profile-menu-right:' + width / 4 + 'px';
    profile.innerHTML = '<div class="header-user-email"><span>a@example.test</span></div><div class="header-user-profile-actions"><button>Usage</button></div>';
    doc.body.appendChild(profile);
    const label = profile.querySelector('span');
    const win = viewport.contentWindow;
    const menuWidth = profile.getBoundingClientRect().width;
    if (label.scrollWidth > label.clientWidth) throw Error(width + ': a short Profile email must fit');
    const longEmail = 'x'.repeat(300) + '@example.test';
    label.textContent = longEmail;
    const badge = label.getBoundingClientRect();
    if (Math.abs(badge.width - width * 0.9) > 1 || badge.left < 0 || badge.right > width + 1 ||
        label.scrollWidth <= label.clientWidth || win.getComputedStyle(label).textOverflow !== 'ellipsis' ||
        profile.getBoundingClientRect().width !== menuWidth || label.textContent !== longEmail) {
      throw Error(width + ': a long Profile email must ellipsize in the viewport without widening the menu or losing its full text');
    }
    const fonts = doc.createElement('link');
    fonts.rel = 'stylesheet';
    fonts.href = '/fonts/mono.css';
    await new Promise((resolve, reject) => {
      fonts.onload = resolve;
      fonts.onerror = reject;
      doc.head.append(fonts);
    });
    for (const weight of [400, 600]) {
      if (!(await doc.fonts.load(weight + ' 14px "JetBrains Mono"')).length) throw Error('Missing Dashboard font ' + weight);
    }
    await verifyResponsiveDashboard(doc, width, fullFrame);
    viewport.remove();
  }
  // FontFaceSet.load returns no faces for a system fallback or missing declaration.
  async function verifyBrandFonts(doc, word, defaultSize) {
    const proportional = ['Inter', 'Source Sans 3', 'IBM Plex Sans', 'Atkinson Hyperlegible', 'Manrope',
      'Nunito Sans', 'Source Serif 4', 'Lora', 'DM Sans', 'Space Grotesk', 'Fraunces', 'Libre Baskerville'];
    const monospace = ['IBM Plex Mono', 'Fira Code',
      'Atkinson Hyperlegible Mono', 'Cascadia Code', 'Cascadia Mono', 'Geist Mono',
      'Google Sans Code', 'Inconsolata', 'Intel One Mono', 'Kode Mono',
      'Martian Mono', 'Noto Sans Mono', 'Red Hat Mono', 'Roboto Mono',
      'Source Code Pro', 'Spline Sans Mono', 'SUSE Mono', 'Victor Mono',
    ];
    const context = doc.createElement('canvas').getContext('2d');
    for (const family of [...proportional, ...monospace]) {
      doc.documentElement.dataset.brandFont = family.toLowerCase().replaceAll(' ', '-');
      const style = doc.defaultView.getComputedStyle(word);
      if (!style.fontFamily.includes(family) || style.fontSize !== defaultSize) throw Error('Wrong loader font: ' + family);
      await Promise.all([400, 600, 700].map(async weight => {
        const faces = await doc.fonts.load(weight + ' ' + defaultSize + ' ' + style.fontFamily, word.textContent);
        if (!faces.some(face => face.family.includes(family) && face.status === 'loaded')) throw Error('Missing font: ' + family);
        if (monospace.includes(family)) {
          context.font = weight + ' 16px ' + style.fontFamily;
          if (context.measureText('iiii').width !== context.measureText('WWWW').width) throw Error('Uneven grid: ' + family);
        }
      }));
      if (word.scrollWidth > word.clientWidth + 1) throw Error('Clipped loader title: ' + family);
    }
  }
  // REQ-AGENT-346 AC6 / REQ-SETUP-034 AC4 / REQ-SETUP-037 AC5: measure the same word in
  // Terminal's button row and Vibe's portal with the deployed font sheet.
  function verifyButtonLabelTypography(doc) {
    const base = doc.createElement('style');
    base.textContent = ${JSON.stringify(appBaseCss)};
    doc.head.prepend(base);
    const terminal = doc.body.appendChild(doc.createElement('div'));
    terminal.className = 'floating-terminal-buttons';
    terminal.innerHTML = '<div class="floating-btn-row"><span class="floating-btn-label visible">VALIDATOR</span></div>';
    const vibe = doc.body.appendChild(doc.createElement('div'));
    vibe.className = 'vibe-button-labels';
    vibe.style.visibility = 'visible';
    vibe.innerHTML = '<span class="floating-btn-label visible">Validator</span>';
    const reference = terminal.querySelector('span');
    const hint = vibe.querySelector('span');
    for (const [id, family, scale] of [['system', 'system-ui', 80], ['georgia', 'Georgia', 100],
      ['inter', 'Brand Inter', 110], ['', 'JetBrains Mono', 120], ['', 'JetBrains Mono', 90]]) {
      if (scale === 90) delete doc.documentElement.dataset.brandScale;
      else doc.documentElement.dataset.brandScale = String(scale);
      if (id) doc.documentElement.dataset.brandFont = id;
      else delete doc.documentElement.dataset.brandFont;
      const style = doc.defaultView.getComputedStyle(reference);
      const actual = doc.defaultView.getComputedStyle(hint);
      const body = doc.defaultView.getComputedStyle(doc.body);
      if (!style.fontFamily.includes(family) || style.fontFamily !== body.fontFamily || style.fontSize !== body.fontSize ||
          Math.abs(parseFloat(style.fontSize) - 14 * scale / 100) > 0.01 || style.fontWeight !== body.fontWeight ||
          style.lineHeight !== body.lineHeight || style.color !== 'rgb(255, 255, 255)' || style.backgroundColor !== 'rgba(0, 0, 0, 0.8)' ||
          Math.abs(parseFloat(style.paddingTop) - 2 * scale / 100) > 0.01 ||
          Math.abs(parseFloat(style.paddingLeft) - 8 * scale / 100) > 0.01 ||
          style.borderRadius !== '4px' || hint.innerText !== 'VALIDATOR' || hint.innerText !== reference.innerText ||
          reference.getBoundingClientRect().width !== hint.getBoundingClientRect().width ||
          reference.getBoundingClientRect().height !== hint.getBoundingClientRect().height ||
          ['fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'color', 'backgroundColor', 'padding', 'borderRadius',
            'boxShadow', 'transition', 'opacity', 'pointerEvents'].some(key => style[key] !== actual[key])) {
        throw Error('Vibe and Terminal labels must match scaled workspace text: ' + family);
      }
    }
    delete doc.documentElement.dataset.brandScale;
    base.remove();
    terminal.remove();
    vibe.remove();
  }
  function checkCompactMetadata(group, width) {
    const [label, separator, size] = group.children;
    const range = group.ownerDocument.createRange();
    const text = cell => { range.selectNodeContents(cell); return range.getBoundingClientRect(); };
    const right = group.getBoundingClientRect().right;
    const initial = size.textContent;
    for (const sample of ['0 B', '206.13 MB', '1023.99 GB']) {
      size.textContent = sample;
      const first = text(label), pipe = text(separator), last = text(size);
      if (Math.abs(pipe.left - first.right - 4) > 1 || Math.abs(last.left - pipe.right - 4) > 1
          || Math.abs(last.right - right) > 1 || Math.abs(first.top - last.top) > 1
          || Math.abs(group.getBoundingClientRect().left - first.left) > 1) {
        throw Error(width + ': expected compact metadata with 4px gaps and right-aligned size: ' + group.textContent);
      }
    }
    size.textContent = initial;
  }
  async function verifyResponsiveDashboard(doc, width, fullFrame) {
    // Compare the Dashboard to the populated Chat frame at the same viewport.
    const styles = doc.createElement('style');
    styles.textContent = ${JSON.stringify([dashboardReset, ...dashboardCss].join('\n')).replaceAll('<', '\\u003c')};
    doc.head.prepend(styles);
    const boot = doc.createElement('div');
    const bootCss = doc.createElement('style');
    bootCss.textContent = ${JSON.stringify(bootStyle)};
    doc.head.append(bootCss);
    doc.documentElement.dataset.booting = '';
    boot.id = 'app-boot';
    const word = boot.appendChild(doc.createElement('span'));
    doc.body.append(boot);
    const area = boot.getBoundingClientRect();
    let previous;
    for (const text of ['CODEFLARE', 'M/W02i8!1']) {
      word.textContent = text;
      const rect = word.getBoundingClientRect();
      if (!rect.width || rect.left < 0 || rect.right > area.right || Math.abs(rect.left + rect.width / 2 - area.width / 2) > 1
          || Math.abs(rect.top + rect.height / 2 - area.height / 2) > 1 || previous && previous.width !== rect.width
          || doc.defaultView.getComputedStyle(boot).pointerEvents !== 'none') throw Error(width + ': unstable application loader');
      previous = rect;
    }
    doc.documentElement.style.setProperty('--boot-length', '32');
    word.textContent = 'W'.repeat(32);
    const splashIcon = boot.appendChild(doc.createElement('img'));
    splashIcon.width = splashIcon.height = 96;
    const longName = word.getBoundingClientRect();
    const image = splashIcon.getBoundingClientRect();
    if (longName.left < 0 || longName.right > area.right || image.top < 0 || image.bottom >= longName.top
      || Math.abs(image.left + image.width / 2 - area.width / 2) > 1) throw Error(width + ': branded splash overflow');
    const defaultSize = doc.defaultView.getComputedStyle(word).fontSize;
    doc.documentElement.dataset.brandFont = 'system';
    const branded = doc.defaultView.getComputedStyle(word);
    if (!branded.fontFamily.includes('system-ui') || branded.fontSize !== defaultSize
        || word.getBoundingClientRect().width > area.width + 1) throw Error(width + ': branded loader family, size or overflow');
    if (width === 390) await verifyBrandFonts(doc, word, defaultSize);
    delete doc.documentElement.dataset.brandFont;
    doc.documentElement.style.removeProperty('--boot-length');
    boot.remove();
    bootCss.remove();
    delete doc.documentElement.dataset.booting;
    if (width === 390 || width === 1024) verifyButtonLabelTypography(doc);
    function checkFloatingPanels() {
      for (const classes of ['operator-activity-panel operator-dropdown', 'header-user-dropdown', 'header-user-profile-actions',
        'header-timer-dropdown', 'create-session-dialog', 'clone-picker', 'session-context-menu', 'session-limit-popup',
        'downloads-disabled-popup', 'terminal-tab-close-popup', 'operator-role-help', 'repository-restore-notice']) {
        const popup = doc.body.appendChild(doc.createElement('div'));
        popup.className = classes;
        popup.style.animation = 'none';
        const style = doc.defaultView.getComputedStyle(popup);
        if (!style.backgroundColor.endsWith(', 0.9)') || style.opacity !== '1' || style.backdropFilter !== 'none') {
          throw Error(width + ': expected 90% backing without blur or faded content for ' + classes);
        }
        popup.remove();
      }
    }
    checkFloatingPanels();
    function checkOverlayBackdrops() {
      const root = doc.body.appendChild(doc.createElement('div'));
      const add = (classes, parent = root) => {
        const node = parent.appendChild(doc.createElement('div'));
        node.className = classes;
        node.style.animation = 'none';
        return node;
      };
      const style = (node, pseudo) => doc.defaultView.getComputedStyle(node, pseudo);
      const shade = (node, panel, pseudo) => {
        const layer = style(node, pseudo);
        const foreground = style(panel);
        if (layer.position !== 'fixed' || layer.display === 'none' || layer.backgroundColor !== 'rgba(0, 0, 0, 0.5)'
            || ['top', 'left', 'bottom', 'right'].some(side => layer[side] !== '0px')
            || ((pseudo || !node.contains(panel)) && !(Number(layer.zIndex) < Number(foreground.zIndex))) || foreground.opacity !== '1'
            || (pseudo && (layer.content === 'none' || layer.pointerEvents !== 'none'))) {
          throw Error(width + ': expected one full-screen shade behind ' + panel.className);
        }
      };
      for (const [backdrop, panel] of [
        ['header-profile-dismiss-surface', 'header-user-dropdown header-user-dropdown--profile header-user-dropdown--sheet'],
        ['header-user-dropdown-overlay', 'header-user-dropdown header-user-dropdown--portal'],
        ['csd-backdrop', 'create-session-dialog'], ['csd-backdrop csd-backdrop--agent', 'create-session-dialog create-session-dialog--agent'],
        ['slp-backdrop', 'session-limit-popup'], ['clone-picker-backdrop', 'clone-picker'],
        ['ddp-backdrop', 'downloads-disabled-popup'], ['tiling-overlay-backdrop', 'tiling-overlay'],
      ]) {
        const layer = add(backdrop);
        const popup = add(panel, backdrop === 'header-user-dropdown-overlay' ? layer : root);
        shade(layer, popup);
        if (['csd-backdrop', 'slp-backdrop'].includes(backdrop) && (style(layer).pointerEvents === 'none') !== (width > 640)) {
          throw Error(width + ': changed outside-click handling for ' + backdrop);
        }
        root.replaceChildren();
      }
      // Enter activates buttons without the outside mousedown that normally closes the first menu.
      const header = add('header');
      const actions = add('header-actions', header);
      const timerHost = add('header-timer-wrapper', actions);
      const userHost = add('header-user-wrapper', actions);
      const timer = add('header-timer-dropdown', timerHost);
      shade(actions, timer, '::before');
      const profile = add('header-user-dropdown header-user-dropdown--profile', userHost);
      shade(actions, profile, '::before');
      if ([timerHost, userHost].some(host => style(host, '::before').content !== 'none')) throw Error(width + ': stacked inline menu shades');
      timer.remove();
      shade(actions, profile, '::before');
      for (const name of ['operator-activity-backdrop', 'header-profile-dismiss-surface', 'header-user-dropdown-overlay', 'storage-panel-backdrop open', 'settings-backdrop open']) {
        const portal = add(name);
        const behind = style(actions, '::before');
        if (behind.content !== 'none' && behind.backgroundColor !== 'rgba(0, 0, 0, 0)') throw Error(width + ': doubled shade under ' + name);
        portal.remove();
        shade(actions, profile, '::before');
      }
      const sessions = add('session-dropdown__backdrop', header);
      if (style(actions, '::before').content !== 'none' || style(sessions).backgroundColor !== 'rgba(0, 0, 0, 0.5)') {
        throw Error(width + ': switcher must take over the inline shade');
      }
      const higher = add('operator-activity-backdrop');
      if (style(sessions).backgroundColor !== 'rgba(0, 0, 0, 0)') throw Error(width + ': doubled switcher and Operators shade');
      higher.remove();
      sessions.remove();
      shade(actions, profile, '::before');
      profile.remove();
      if (style(actions, '::before').content !== 'none') throw Error(width + ': shade left after last menu closed');
      header.remove();
      for (const [wrapper, panel] of [['terminal-tabs', 'terminal-tab-close-popup'],
        ['analytics-date-stepper', 'analytics-month-dialog']]) {
        const host = add(wrapper);
        const popup = add(panel, host);
        shade(host, popup, '::before');
        popup.remove();
        if (style(host, '::before').content !== 'none') throw Error(width + ': shade left after closing ' + panel);
        host.remove();
      }
      const outer = add('session-dropdown__backdrop');
      const switcher = add('session-dropdown ' + (width <= 640 ? 'session-dropdown--bottom-sheet' : 'session-dropdown--popover'));
      shade(outer, switcher);
      const inner = add('session-context-menu__backdrop');
      const menu = add('session-context-menu');
      shade(inner, menu);
      if (style(outer).backgroundColor !== 'rgba(0, 0, 0, 0)' || Number(style(inner).zIndex) <= Number(style(switcher).zIndex)) {
        throw Error(width + ': Session actions must replace the switcher shade');
      }
      menu.remove();
      inner.remove();
      shade(outer, switcher);
      root.replaceChildren();
      for (const name of ['storage-panel-backdrop open', 'settings-backdrop open']) {
        const portal = add('operator-activity-backdrop');
        const panel = add('operator-activity-panel operator-activity-panel--portal operator-dropdown');
        const lower = add(name);
        lower.style.transition = 'none';
        shade(portal, panel);
        if (style(lower).backgroundColor !== 'rgba(0, 0, 0, 0)' || style(lower).pointerEvents !== 'auto') {
          throw Error(width + ': Operators must replace only the paint of ' + name);
        }
        panel.remove();
        portal.remove();
        if (style(lower).backgroundColor !== 'rgba(0, 0, 0, 0.5)' || style(lower).opacity !== '1') {
          throw Error(width + ': missing shade after closing Operators over ' + name);
        }
        lower.remove();
      }
      const operatorLayer = add('operator-activity-backdrop');
      const operators = add('operator-activity-panel operator-activity-panel--portal operator-dropdown');
      shade(operatorLayer, operators);
      if (style(operatorLayer).pointerEvents !== 'auto') throw Error(width + ': Operators shade must intercept outside clicks over embedded workspaces');
      const sheet = add('header-profile-dismiss-surface');
      if (style(operatorLayer).backgroundColor !== 'rgba(0, 0, 0, 0)') throw Error(width + ': double shade under Profile sheet');
      sheet.remove();
      shade(operatorLayer, operators);
      const view = add('operator-dropdown-view', operators);
      const role = add('operator-role', view);
      const help = add('operator-role-help', role);
      shade(role, help, '::before');
      if (style(operatorLayer).backgroundColor !== 'rgba(0, 0, 0, 0)') throw Error(width + ': doubled Operator shade');
      view.hidden = true;
      shade(operatorLayer, operators);
      view.remove();
      shade(operatorLayer, operators);
      root.remove();
    }
    checkOverlayBackdrops();
    const storage = doc.body.appendChild(doc.createElement('aside'));
    storage.className = 'storage-panel open';
    storage.style.cssText = 'max-height:300px;transition:none;animation:none';
    // REQ-STOR-016/265: measure the production styles with the same labels and
    // selection states exercised through the Solid controls in StorageBrowser.test.
    const icon = '<svg width="19" height="19" aria-hidden="true"></svg>';
    const actions = ['Sync now', 'Hidden', 'Select', 'New folder', 'Upload', 'Refresh'];
    storage.innerHTML = '<style>:where(.storage-panel *){box-sizing:border-box;margin:0;padding:0;font-family:inherit;scrollbar-width:thin}'
      + ':where(.storage-panel button){font-size:inherit;color:inherit;background:none;border:0}</style>'
      + '<div class="storage-browser"><header class="storage-panel-header"><h2 class="storage-panel-title">' + icon + 'Storage Browser</h2>'
      + '<button class="storage-icon-btn">↑</button><nav class="storage-breadcrumbs"><button class="breadcrumb-item">Uploads</button></nav></header>'
      + '<div class="storage-browser-header"><div class="storage-actions">'
      + actions.map(label => '<button class="storage-icon-btn">' + icon + '<span>' + label + '</span></button>').join('')
      + '</div></div><div class="storage-drop-zone"></div></div>';
    const zone = storage.querySelector('.storage-drop-zone');
    const toolbar = storage.querySelector('.storage-actions');
    const controls = storage.querySelector('.storage-browser-header');
    const box = element => element.getBoundingClientRect();
    const inside = (child, parent) => {
      const rect = box(child), bounds = box(parent);
      return rect.height > 0 && rect.width > 0 && rect.top >= bounds.top - 1 && rect.bottom <= bounds.bottom + 1
        && rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1;
    };
    const file = '<div class="storage-item storage-item--file"><svg class="storage-item-icon" width="19" height="19"></svg>'
      + '<button class="storage-item-name">Getting Started.md</button>'
      + '<span class="storage-item-details"><span class="storage-item-modified">Nov 6</span><span aria-hidden="true">|</span><span class="storage-item-size">4.8 KB</span></span></div>';
    zone.innerHTML = file;
    const cells = [...zone.querySelectorAll('.storage-item-name, .storage-item-size, .storage-item-modified')];
    const sizes = cells.map(cell => doc.defaultView.getComputedStyle(cell).fontSize);
    checkCompactMetadata(zone.querySelector('.storage-item-details'), width);
    const [name, date, size] = cells.map(box);
    if (new Set(sizes).size !== 1 || !cells.every(cell => inside(cell, zone)) || name.right > date.left || Math.abs(name.top + name.bottom - size.top - size.bottom) > 2
        || date.right > size.left || Math.abs(size.top - date.top) > 1) {
      throw Error(width + ': Storage needs date then size to the right of the filename: ' + sizes);
    }
    const small = storage.offsetHeight;
    zone.innerHTML = file.repeat(30);
    const top = toolbar.getBoundingClientRect().top;
    zone.scrollTop = zone.scrollHeight;
    const storageStyle = doc.defaultView.getComputedStyle(storage);
    if (storageStyle.backgroundColor !== 'rgba(25, 31, 35, 0.9)' || storageStyle.opacity !== '1'
        || doc.defaultView.getComputedStyle(zone).backgroundColor !== 'rgba(0, 0, 0, 0)') {
      throw Error(width + ': Storage needs a single 90% backing without fading the contents');
    }
    if (storage.offsetHeight <= small || storage.offsetHeight > 301 || !zone.scrollTop
        || zone.lastElementChild.getBoundingClientRect().bottom > storage.getBoundingClientRect().bottom + 1
        || toolbar.getBoundingClientRect().top !== top) throw Error(width + ': Storage must grow, then scroll files only');
    zone.innerHTML = file;
    if (storage.offsetHeight !== small) throw Error(width + ': Storage did not shrink after navigating back');
    if (width <= 640) {
      storage.style.maxHeight = fullFrame.height + 'px';
      storage.style.setProperty('--storage-available', storage.style.maxHeight);
      const sheet = box(storage);
      const handle = doc.defaultView.getComputedStyle(storage, '::before');
      if (handle.width !== '36px' || handle.height !== '4px' || storageStyle.borderTopLeftRadius !== '12px'
          || storageStyle.borderTopColor !== 'rgb(83, 101, 109)' || Math.abs(sheet.bottom - doc.defaultView.innerHeight) > 1 || Math.abs(sheet.height - small) > 1
          || sheet.bottom - box(zone.lastElementChild).bottom > 20) {
        throw Error(width + ': short phone Storage must hug the list at the visible bottom');
      }
    }
    const resizeStorage = height => {
      storage.style.maxHeight = height + 'px';
      storage.style.setProperty('--storage-available', height + 'px');
    };
    resizeStorage(480);
    const surface = doc.defaultView.getComputedStyle(storage.querySelector('.storage-browser'));
    if (parseFloat(surface.borderLeftWidth) || parseFloat(surface.borderRightWidth) || surface.boxShadow !== 'none'
        || surface.backgroundColor !== 'rgba(0, 0, 0, 0)'
        || Math.abs(box(storage).width - (width <= 640 ? width : 468)) > 1) {
      throw Error(width + ': expected one flat Storage surface at the panel or sheet width');
    }
    const title = storage.querySelector('.storage-panel-title');
    const crumb = storage.querySelector('.breadcrumb-item');
    const up = storage.querySelector('.storage-panel-header .storage-icon-btn');
    const pathRail = crumb.parentElement;
    if (!inside(crumb, storage) || box(up).top < box(title).bottom - 1 || box(up).left > box(title).left + 1
        || box(crumb).left < box(up).right - 1 || box(storage).right - box(pathRail).right > 18
        || Math.abs(box(crumb).top - box(up).top) > 1 || box(crumb).bottom > box(toolbar).top + 1) {
      throw Error(width + ': Storage needs a left-aligned Up and full path row below its title');
    }
    const upLeft = box(up).left;
    const longCrumb = crumb.cloneNode(true);
    longCrumb.textContent = 'nested-directory-'.repeat(8);
    pathRail.append(longCrumb);
    pathRail.scrollLeft = pathRail.scrollWidth;
    if (!pathRail.scrollLeft || box(up).left !== upLeft || box(longCrumb).right > box(pathRail).right + 1
        || (width <= 640 && Math.abs(box(storage).bottom - doc.defaultView.innerHeight) > 1)) {
      throw Error(width + ': Storage path must scroll independently without moving Up or the phone sheet');
    }
    longCrumb.remove();
    up.remove();
    crumb.remove();
    if (box(toolbar).top - box(title).bottom >= 44) throw Error(width + ': root Storage reserves an empty path row');
    pathRail.append(crumb);
    pathRail.before(up);
    for (const button of toolbar.children) {
      const label = button.querySelector('span');
      if (!inside(button, controls) || !inside(label, button) || label.scrollWidth > button.clientWidth + 1
          || Math.abs(box(button).top - box(toolbar.firstElementChild).top) > 1
          || box(button.querySelector('svg')).bottom > box(label).top + 1) {
        throw Error(width + ': clipped or misplaced Storage toolbar label: ' + label.textContent);
      }
    }
    const checkbox = '<input type="checkbox" class="storage-item-checkbox">';
    const selectable = file.replace('</div>', checkbox + '</div>');
    const photo = selectable.replace('Getting Started.md', 'Screenshot_20261218_112743_Samsung Browser_Storage Browser selection with a long filename.jpg');
    const folder = '<div class="storage-item storage-item--folder"><svg class="storage-item-icon" width="19" height="19"></svg>'
      + '<button class="storage-item-folder-meta">~/Uploads/Reports</button>'
      + '<span class="storage-folder-totals"><span>555</span><span aria-hidden="true">|</span><span class="storage-item-size">72.25 MB</span></span>' + checkbox + '</div>';
    zone.innerHTML = folder + photo + selectable.repeat(30);
    zone.scrollTop = 0;
    const totals = zone.querySelector('.storage-folder-totals');
    checkCompactMetadata(totals, width);
    if (box(zone.querySelector('.storage-item-folder-meta')).right > box(totals).left || totals.scrollWidth > totals.clientWidth + 1) {
      throw Error(width + ': folder path must leave count and size visible');
    }
    const longFileName = zone.querySelector('.storage-item-name');
    const details = zone.querySelector('.storage-item-details');
    const longCheck = longFileName.parentElement.querySelector('input');
    const detailsLeft = box(details).left, checkLeft = box(longCheck).left;
    longFileName.scrollLeft = longFileName.scrollWidth;
    if (!longFileName.scrollLeft || box(details).left !== detailsLeft || box(longCheck).left !== checkLeft
        || box(longFileName).right > box(details).left
        || Math.abs(box(longFileName).top + box(longFileName).bottom - box(details).top - box(details).bottom) > 2) {
      throw Error(width + ': long names must scroll independently beside file metadata');
    }
    const firstBoxes = [...zone.querySelectorAll('input')].slice(0, 2);
    for (const check of firstBoxes) {
      check.checked = true;
      check.parentElement.classList.add('storage-item--selected');
    }
    const footer = doc.createElement('footer');
    footer.className = 'storage-selection-footer';
    footer.innerHTML = '<span role="status">2 selected</span><button class="storage-action-btn storage-action-btn--download">' + icon + '<span>Download</span></button>'
      + '<button class="storage-action-btn storage-action-btn--delete">' + icon + '<span>Delete</span></button>';
    zone.after(footer);
    const [count, download, remove] = footer.children;
    function checkFooter() {
      if (!inside(footer, storage) || box(zone).bottom > box(footer).top + 1
          || box(count).right > box(download).left || box(download).right > box(remove).left
          || [count, download, remove].some(item => !inside(item, footer) || item.scrollWidth > item.clientWidth + 1
            || Math.abs(box(item).top + box(item).bottom - box(count).top - box(count).bottom) > 2)) {
        throw Error(width + ': selected count, Download and Delete must fit together below the list');
      }
    }
    checkFooter();
    for (const check of firstBoxes) {
      const row = check.parentElement;
      if (!inside(check, zone) || !inside(check, row) || Math.abs(box(check).right - box(firstBoxes[0]).right) > 1
          || [...row.querySelectorAll('span, button')].some(cell => !inside(cell, row) || box(cell).right > box(check).left)) {
        throw Error(width + ': long names and metadata must leave the right-hand checkbox reachable');
      }
    }
    const footerTop = box(footer).top;
    const toolbarTop = box(toolbar).top;
    zone.scrollTop = zone.scrollHeight;
    checkFooter();
    if (!zone.scrollTop || box(footer).top !== footerTop || box(toolbar).top !== toolbarTop || !inside(zone.lastElementChild, zone)) {
      throw Error(width + ': scrolling to the last file moved Storage actions or obscured the file');
    }
    storage.style.width = '360px';
    // Leave room for the extra action row while still forcing the notice to scroll.
    resizeStorage(248);
    controls.insertAdjacentHTML('beforeend', '<div class="storage-sync-notice storage-sync-notice--error" role="status">Sync failed. If local disk is full, free local space, then click the cloud Sync now button to retry. Deleting only from R2 does not immediately free local disk space.</div>');
    const notice = controls.querySelector('[role="status"]');
    const controlTop = controls.getBoundingClientRect().top;
    controls.scrollTop = controls.scrollHeight;
    if (!notice.offsetHeight || notice.getBoundingClientRect().bottom > controls.getBoundingClientRect().bottom + 1) {
      throw Error(width + ': sync recovery message clipped in a short pane');
    }
    controls.scrollTop += notice.getBoundingClientRect().top - controlTop;
    if (notice.getBoundingClientRect().top < controlTop - 1) throw Error(width + ': sync error start unreachable');
    checkFooter();
    zone.scrollTop = zone.scrollHeight;
    if (storage.offsetHeight > 248 || zone.clientHeight < 44 || !zone.scrollTop
        || controls.getBoundingClientRect().top !== controlTop
        || box(zone.lastElementChild).bottom > box(footer).top + 1) {
      throw Error(width + ': short Storage pane must keep the last file reachable');
    }
    // A keyboard can leave less room than the title, controls and one file.
    for (const height of [184, 104]) {
      resizeStorage(height);
      controls.scrollTop = controls.scrollHeight;
      storage.scrollTop += box(controls).bottom - box(storage).bottom + 2;
      if (box(notice).bottom > box(controls).bottom + 1 || box(notice).bottom > box(storage).bottom + 1) {
        throw Error(width + ': compact sync notice clipped');
      }
      storage.scrollTop = storage.scrollHeight;
      checkFooter();
      zone.scrollTop = zone.scrollHeight;
      storage.scrollTop += box(zone).bottom - box(storage).bottom + 2;
      const lastName = zone.lastElementChild.querySelector('.storage-item-name');
      if (storage.offsetHeight > height || zone.clientHeight < 44 || !inside(lastName, zone) || !inside(lastName, storage)) {
        throw Error(width + ': compact listing clipped');
      }
    }
    resizeStorage(248);
    if (storage.scrollTop || storage.offsetHeight > 248 || controls.getBoundingClientRect().top !== controlTop) {
      throw Error(width + ': pinned layout did not recover');
    }
    checkFooter();
    footer.remove();
    zone.innerHTML = file.repeat(30);
    resizeStorage(184);
    zone.scrollTop = zone.scrollHeight;
    if (storage.scrollTop || storage.offsetHeight > 184 || zone.clientHeight < 44 || !zone.scrollTop
        || box(zone.lastElementChild).bottom > box(storage).bottom + 1) {
      throw Error(width + ': short Storage pane must recover after leaving selection mode');
    }
    const failure = doc.createElement('div');
    failure.className = 'storage-error';
    failure.innerHTML = '<p>' + 'Folder listing temporarily unavailable. '.repeat(5) + '</p><button>Retry</button>';
    zone.replaceWith(failure);
    failure.scrollTop = 0;
    if (failure.firstElementChild.getBoundingClientRect().top < failure.getBoundingClientRect().top - 1) {
      throw Error(width + ': listing error start clipped');
    }
    failure.scrollTop = failure.scrollHeight;
    if (!failure.scrollTop || !inside(failure.lastElementChild, failure) || !inside(failure.lastElementChild, storage)) {
      throw Error(width + ': listing Retry clipped');
    }
    storage.remove();
    verifyWorkspaceHeaderIcons(doc, width);
    verifyCodeFrame(doc, width, fullFrame);
    verifyDashboardLayout(doc, width, fullFrame, false);
    verifyDashboardLayout(doc, width, fullFrame, true);
  }
  // REQ-AGENT-278, REQ-VAULT-022 AC4: compare the rendered icon fills, including state colors.
  function verifyWorkspaceHeaderIcons(doc, width) {
    const header = doc.querySelector('.layout-workspace > .header');
    const icon = '<svg width="20" height="20" fill="currentColor"></svg>';
    const sessions = width <= 640 ? '<span>' + icon + '</span>'
      : '<span class="session-switcher__name">CODEFLARE</span><span class="session-switcher__chevron">' + icon + '</span>';
    header.innerHTML = '<div class="header-navigation"><div class="header-logo"><svg class="header-logo-icon" width="22" height="22" fill="currentColor"></svg></div>'
      + '<div class="session-switcher-wrapper"><div class="session-switcher' + (width <= 640 ? ' session-switcher--mobile' : '') + '" role="button">' + sessions + '</div></div></div>'
      + '<div class="header-actions"><button class="session-switcher" data-workspace-mode="chat">Vibe Mode</button></div>';
    header.classList.add('header-with-workspace-mode');
    const actions = header.querySelector('.header-actions');
    const modeStyle = doc.defaultView.getComputedStyle(actions.firstElementChild);
    if (width > 640) {
      const name = doc.defaultView.getComputedStyle(header.querySelector('.session-switcher__name'));
      if (name.fontSize !== modeStyle.fontSize || name.fontWeight !== modeStyle.fontWeight) {
        throw Error(width + ': session name must match workspace mode size and weight');
      }
    }
    const primary = modeStyle.color;
    if (primary !== 'rgb(250, 250, 250)') throw Error(width + ': workspace mode must retain its white base');
    const accent = 'rgb(255, 153, 0)';
    header.style.setProperty('--color-accent', accent);
    function checkIcon(svg, expected) {
      const fill = doc.defaultView.getComputedStyle(svg).fill;
      if (fill !== expected) throw Error(width + ': ' + svg.parentElement.className + ' expected ' + expected + ', got ' + fill);
    }
    checkIcon(header.querySelector('.header-logo-icon'), accent);
    checkIcon(header.querySelector('.session-switcher svg'), primary);
    function checkAction(name, expected, attributes = {}) {
      const action = doc.createElement('button');
      action.className = name;
      for (const [key, value] of Object.entries(attributes)) action.setAttribute(key, value);
      action.innerHTML = icon;
      actions.append(action);
      checkIcon(action.firstElementChild, expected);
      action.remove();
    }
    for (const name of ['header-user-menu', 'header-vscode-button', 'header-icon-button operator-activity-trigger', 'header-settings-button']) {
      checkAction(name, primary);
    }
    checkAction('header-storage-button', primary, { 'aria-expanded': 'false' });
    checkAction('header-storage-button', accent, { 'aria-expanded': 'true' });
    for (const status of ['available', 'timeout', 'error']) {
      checkAction('header-vault-button header-vault-button--' + status, primary, { 'aria-disabled': 'false' });
    }
    checkAction('header-vault-button header-vault-button--preparing', accent, { 'aria-disabled': 'true' });
    checkAction('header-vault-button header-vault-button--armed', 'rgb(34, 197, 94)', { 'aria-disabled': 'false' });
    const vault = doc.createElement('div');
    vault.className = 'header-vault-button-wrap';
    vault.innerHTML = '<button class="header-vault-button header-vault-button--idle" aria-disabled="true">' + icon
      + '</button><span class="header-vault-status" role="status"></span>';
    actions.replaceChildren(vault);
    for (const action of ['storage', 'settings']) {
      const button = actions.appendChild(doc.createElement('button'));
      button.className = 'header-' + action + '-button';
    }
    const popup = vault.lastElementChild;
    // REQ-VAULT-033 AC5: change Branding while the same status bubble stays open.
    const base = doc.createElement('style');
    base.textContent = ${JSON.stringify(appBaseCss)};
    doc.head.prepend(base);
    const branding = doc.documentElement.dataset;
    for (const [font, family, scale] of [['system', 'system-ui', 80], ['georgia', 'Georgia', 100],
      ['mono', 'monospace', 120], ['', 'JetBrains Mono', 90]]) {
      if (font) branding.brandFont = font;
      else delete branding.brandFont;
      if (scale === 90) delete branding.brandScale;
      else branding.brandScale = String(scale);
      for (const message of ['Preparing your Vault. The terminal may briefly stop accepting input for a few seconds. It will come right back.', 'Your Vault is ready.']) {
        popup.textContent = message;
        const style = doc.defaultView.getComputedStyle(popup);
        const box = popup.getBoundingClientRect();
        const primaryFamily = style.fontFamily.split(',')[0].replaceAll('"', '');
        if (primaryFamily !== family || Math.abs(parseFloat(style.fontSize) - 14 * scale / 100) > 0.01
            || box.left < 0 || box.right > width || !box.height || box.bottom > doc.defaultView.innerHeight
            || popup.scrollHeight > popup.clientHeight || popup.scrollWidth > popup.clientWidth) {
          throw Error(width + ': Vault status must fit using ' + family + ' at ' + scale + '%');
        }
        if (message.startsWith('Preparing') && Math.abs(box.width - Math.min(240 * scale / 100, width * 0.45)) > 1) {
          throw Error(width + ': Vault preparation bubble did not scale at ' + scale + '%');
        }
      }
    }
    base.remove();
    const mode = doc.createElement('button');
    mode.disabled = true;
    actions.prepend(mode);
    const checkDisabled = control => {
      checkIcon(control.querySelector('svg'), 'rgb(82, 82, 91)');
      if (doc.defaultView.getComputedStyle(control).opacity !== '1'
          || doc.defaultView.getComputedStyle(control.querySelector('svg')).visibility !== 'visible') {
        throw Error(width + ': disabled workspace icons must be solid muted gray');
      }
    };
    checkDisabled(vault.firstElementChild);
    if (width <= 640) {
      const menu = doc.querySelector('.header-user-dropdown--sheet .header-user-profile-actions');
      const overflow = menu.appendChild(doc.createElement('button'));
      overflow.className = 'header-user-dropdown-item';
      overflow.innerHTML = icon + '<span>Vault</span>';
      for (const status of ['idle', 'prewarming', 'preparing', 'armed', 'available']) {
        overflow.dataset.vaultStatus = status;
        const unavailable = status === 'idle' || status === 'prewarming';
        overflow.setAttribute('aria-disabled', String(unavailable || status === 'preparing'));
        if (unavailable) checkDisabled(overflow);
        else checkIcon(overflow.firstElementChild, primary);
        if (doc.defaultView.getComputedStyle(overflow.lastElementChild).color !== primary) {
          throw Error(width + ': Vault icon state must not recolor the Profile label');
        }
      }
      overflow.remove();
    }
    for (const surface of ['chat', 'terminal']) {
      mode.dataset.workspaceMode = surface;
      mode.className = 'session-switcher session-switcher--mobile';
      mode.innerHTML = '<span>' + icon + '</span>';
      checkDisabled(mode);
      if (doc.defaultView.getComputedStyle(mode.firstElementChild).backgroundImage !== 'none') {
        throw Error(width + ': disabled mode must not sweep');
      }
      mode.className = 'session-switcher';
      mode.innerHTML = '<span>Mode</span>' + icon;
      checkDisabled(mode);
    }
  }
  function verifyCodeFrame(doc, width, fullFrame) {
    const layout = doc.querySelector('.layout');
    layout.innerHTML = '<div class="layout-workspace"><header class="header" style="box-sizing:border-box">Codeflare</header>'
      + '<div class="layout-middle"><main class="layout-main"><div class="terminal-tabs">Tab 1 · Tab 2</div>'
      + '<div class="layout-terminal-container"><div class="terminal-wrapper" style="box-sizing:border-box;height:100%;display:flex;flex-direction:column">'
      + '<div class="terminal-container" style="flex:1"></div></div></div></main></div></div>';
    const workspace = layout.firstElementChild, header = workspace.firstElementChild;
    const middle = workspace.querySelector('.layout-middle'), terminal = workspace.querySelector('.layout-terminal-container');
    const phone = doc.defaultView.matchMedia('(max-width: 640px)').matches;
    for (const [kind, tiled, mode, grid] of [
      ['session', false, 'classic', false], ['session', true, 'classic', true], ['session', false, 'classic', false],
      ['multiview', false, 'classic', true], ['session', true, 'herdr', false],
    ]) {
      workspace.classList.toggle('layout-workspace--framed', presentation.usesCodeFrame({ phone, kind, mode, tiled }));
      const area = middle.getBoundingClientRect(), head = header.getBoundingClientRect();
      const expected = grid ? layout.getBoundingClientRect() : fullFrame;
      if (area.left !== expected.left || area.right !== expected.right || area.bottom !== expected.bottom
          || head.left !== area.left || head.right !== area.right || area.top !== head.bottom
          || (grid ? head.top !== 0 : area.top !== expected.top)) throw Error(width + ': Code frame mismatch, grid=' + grid);
      const pane = terminal.getBoundingClientRect();
      if (pane.width !== area.width || pane.bottom !== area.bottom || pane.top <= area.top) throw Error(width + ': tabs must fit inside the Code frame');
      const surface = terminal.querySelector('.terminal-container');
      for (const inset of [360, 390, 0]) {
        workspace.style.setProperty('--workspace-keyboard-inset', inset + 'px');
        if (inset) workspace.setAttribute('data-workspace-keyboard', 'open');
        else workspace.removeAttribute('data-workspace-keyboard');
        const fitted = surface.getBoundingClientRect();
        const top = !inset || phone || grid ? head.top : head.top / 2;
        const bottom = inset ? layout.getBoundingClientRect().bottom - inset : area.bottom;
        if (Math.abs(header.getBoundingClientRect().top - top) > 1 || Math.abs(fitted.bottom - bottom) > 1
            || Math.abs(fitted.top - (pane.top - head.top + top)) > 1 || fitted.width !== pane.width) {
          throw Error(width + ': Code must reserve keyboard space exactly once and restore on close, inset=' + inset + ', grid=' + grid);
        }
      }
    }
    if (phone) return;
    workspace.classList.remove('layout-workspace--framed');
    const main = middle.querySelector('main');
    for (const count of (width < 1024 ? [2] : [2, 3, 4])) {
      const grid = doc.createElement('div');
      grid.className = 'tiled-terminal-container tiled--' + (count === 4 ? '4-grid' : count + '-split');
      main.replaceChildren(grid);
      // Chat DOM order stays stable as selection changes. The selected order
      // determines the visible slots, even for the three-pane spanning tile.
      const chats = doc.createElement('div');
      chats.style.display = 'contents';
      grid.append(chats);
      const slots = [];
      for (let i = count - 1; i >= 0; i--) {
        const slot = doc.createElement('div');
        slot.className = 'tiled-terminal-slot';
        slot.dataset.slot = i;
        slot.style.order = i;
        if (i !== 1) {
          slot.classList.add('pi-web-chat');
          slot.innerHTML = '<div class="pi-web-chat__space"><iframe class="pi-web-chat__frame"></iframe></div>';
          chats.append(slot);
        } else grid.append(slot);
        slots[i] = slot;
      }
      const first = slots[0].getBoundingClientRect(), second = slots[1].getBoundingClientRect();
      if (first.left || first.top !== header.getBoundingClientRect().bottom || second.right !== width
          || first.right + 2 !== second.left || slots[count - 1].getBoundingClientRect().bottom !== layout.getBoundingClientRect().bottom
          || (count === 3 && first.height !== 2 * second.height + 2)) throw Error(width + ': mixed grid does not fill the workspace');
      for (const frame of grid.querySelectorAll('iframe')) {
        const slot = frame.closest('.tiled-terminal-slot');
        if (frame.offsetWidth !== slot.clientWidth || frame.offsetHeight !== slot.clientHeight || frame.clientLeft) {
          throw Error(width + ': Vibe must fill its own tile without an inner frame');
        }
      }
    }
  }
  function verifyDashboardLayout(doc, width, fullFrame, tips) {
    const guide = text => tips ? '<div class="dashboard-guide">' + text + '</div>' : '';
    const shortTip = 'Your agent settings carry over across devices and sessions.';
    const longTip = 'Choose an idle timeout in Settings, from one hour up to twelve hours.';
    const strip = '<button class="tips-card" aria-label="Next tip"><svg width="19" height="19"></svg>'
      + '<span class="dashboard-card__content"><span class="dashboard-card__ruler"></span><span class="dashboard-card__text"></span></span>'
      + '<svg width="18" height="18"></svg></button>';
    const metric = '<div class="stat-card__metric"><span class="stat-card__metric-label"><svg width="12" height="12"></svg>Files</span><span class="stat-card__metric-value">12</span></div>';
    const rows = ${JSON.stringify(dashboardRows).replaceAll('<', '\\u003c')};
    const summary = (title, help, login, rows) => '<section class="dashboard-stats-section"><h2>' + title + '</h2><div class="stat-card stat-card--three-metrics">'
      + guide(help) + '<div class="stat-card__header"><svg class="stat-card__icon" width="14" height="14"></svg>' + login + '</div><div class="stat-card__metrics">' + rows.repeat(3) + '</div></div></section>';
    const readings = [['CPU', '18/100%'], ['MEM', '1.2/3.0G'], ['HDD', '2.1G/10G']]
      .map(([label, value]) => metric.replace('Files', label).replace('>12<', '>' + value + '<')).join('');
    const card = '<div class="stat-card session-stat-card" data-status="running"><div class="stat-card__header"><span class="stat-card__icon stat-card__icon--pi"><svg viewBox="2 2 20 20"></svg></span><span class="stat-card__title type-section-header session-stat-card__name">Pi #1 with a very long workspace title that must not move any controls</span><span class="session-stat-card__dot session-stat-card__dot--success"></span><button class="session-stat-card__menu-trigger">⋮</button></div>'
      + '<div class="session-stat-card__body"><div class="stat-card__metrics">' + readings + '</div></div>'
      + '<div class="session-stat-card__details"><span>Transcript <strong>12.4 MB</strong></span><span>Repos <strong>3</strong></span></div></div>';
    doc.querySelector('.layout').innerHTML = '<div class="layout-middle"><main class="layout-main"><div class="dashboard dashboard-container"><div class="dashboard-panel-wrapper"><div class="dashboard-panel-header"><div class="header-logo header-navigation"><img width="22" height="22" class="header-logo-icon" alt=""><span class="header-logo-text header-logo-text--scramble">CODEFLARE</span></div><div class="header-spacer"></div><div class="header-actions"><button class="header-settings-button"><span style="width:20px">⚙</span></button></div></div>'
      + '<div class="dashboard-panel"><div class="dashboard-panel-body"><div class="dashboard-content"><div class="dashboard-shared">'
      + '<div class="dashboard-launch">' + (tips ? strip : '') + '<div class="dashboard-new-session-wrapper"><button class="dashboard-new-session-btn"><span class="dashboard-new-session-label">+ New Session</span></button></div></div>'
      + '<div class="dashboard-overview"><div class="dashboard-summaries">'
      + summary('GitHub Latest', 'Open a repo by name.\\nUse its timestamp to clone.', '<a class="stat-card__title type-section-header dashboard-github-card__link">OctoCat</a>', rows.latest)
      + summary('Storage Usage', 'Check file and folder counts\\nand how much space they use.', '<span class="stat-card__title type-section-header">Example</span>', metric)
      + '</div></div></div></div></div></div></div></div></main></div>';
    const find = selector => doc.querySelector(selector);
    const box = element => element.getBoundingClientRect();
    const near = (actual, expected, label) => {
      if (Math.abs(actual - expected) > 1) throw Error(width + ': ' + label + ': expected ' + expected + ', got ' + actual);
    };
    const scrollToEnd = (scroller, last, fixedGuide) => {
      const guideTop = fixedGuide && box(fixedGuide).top;
      scroller.scrollTop = scroller.scrollHeight;
      if (fixedGuide) near(box(fixedGuide).top, guideTop, 'guide stays above scrolling rows');
      if (!['auto', 'scroll'].includes(doc.defaultView.getComputedStyle(scroller).overflowY) || !scroller.scrollTop
          || box(last).top < box(scroller).top - 1 || box(last).bottom > box(scroller).bottom + 1) {
        throw Error(width + ': cannot scroll to the last item in ' + scroller.className);
      }
      scroller.scrollTop = 0;
    };
    const panel = find('.dashboard-panel'), body = find('.dashboard-panel-body'), content = find('.dashboard-content');
    const launch = find('.dashboard-launch'), overview = find('.dashboard-overview'), summaries = find('.dashboard-summaries');
    const button = find('.dashboard-new-session-btn'), phone = width <= 640;
    const textStyle = element => doc.defaultView.getComputedStyle(element);
    const wide = box(content).width >= 850;
    const primary = 'rgb(232, 232, 232)', secondary = 'rgb(188, 188, 188)';
    function checkInk(element, expected) {
      if (textStyle(element).color !== expected) throw Error(width + ': incorrect text color on ' + element.className + ': ' + textStyle(element).color);
    }
    ${tipLayoutScript}
    function checkRotation() {
      const copy = find('.dashboard-card__content'), ruler = find('.dashboard-card__ruler'), message = find('.dashboard-card__text');
      const action = box(button), next = box(overview).top;
      for (const value of [shortTip, longTip, shortTip]) {
        const letters = Array.from(value);
        ruler.replaceChildren(...letters.map(letter => {
          const span = doc.createElement('span');
          span.textContent = letter;
          return span;
        }));
        const widths = Array.from(ruler.children, glyph => box(glyph).width);
        const { breakAt, measure, scale } = tipLayout.fitTip(value, widths, box(copy).width);
        const fits = widths.reduce((sum, advance) => sum + advance, 0) <= box(copy).width;
        message.style.width = measure + 'px';
        message.style.setProperty('--tip-scale', String(scale));
        message.replaceChildren(...letters.map((letter, i) => {
          const slot = doc.createElement('span');
          slot.className = 'dashboard-card__slot' + (i === breakAt ? ' dashboard-card__break' : '');
          slot.style.width = widths[i] * scale + 'px';
          return slot;
        }));
        for (const shuffle of [true, false]) {
          for (const [i, slot] of Array.from(message.children).entries()) {
            if (shuffle && letters[i] !== ' ') slot.innerHTML = '<svg width="100%" height="100%" viewBox="0 0 16 20" preserveAspectRatio="none"><text x="1" y="15" textLength="14" lengthAdjust="spacingAndGlyphs">█</text></svg>';
            else {
              const glyph = doc.createElement('span');
              glyph.textContent = letters[i];
              slot.replaceChildren(glyph);
            }
          }
          near(box(overview).top, next, 'stable overview during rotation');
          near(box(button).top, action.top, 'stable button during rotation');
          near(box(button).left, action.left, 'stable button horizontal position');
          const bounds = box(copy);
          const first = box(message.firstElementChild), last = box(message.lastElementChild);
          near(last.top - first.top, fits ? 0 : first.height, 'tip wraps only when needed');
          near((first.top + last.bottom) / 2, (bounds.top + bounds.bottom) / 2, 'tip vertically centered');
          let end = bounds.left;
          for (const [i, slot] of Array.from(message.children).entries()) {
            if (letters[i] === ' ') continue;
            const glyph = box(slot.firstElementChild);
            near(glyph.left, box(slot).left, 'tip glyph origin');
            near(glyph.width, box(slot).width, 'tip glyph fits final slot');
            if (!glyph.width || !glyph.height || glyph.left < bounds.left - 1 || glyph.right > bounds.right + 1
                || glyph.top < bounds.top - 1 || glyph.bottom > bounds.bottom + 1) throw Error(width + ': tip glyph outside two-line slot at ' + i);
            end = Math.max(end, glyph.right);
          }
          if (end - bounds.left < box(message).width * 0.8) throw Error(width + ': tip underfills reserved measure');
        }
      }
    }
    function checkLaunch() {
      const action = box(button);
      near(action.height, 50, 'launch height');
      near(parseFloat(textStyle(button).fontSize), 16, 'launch label');
      if (phone) near(action.width, box(content).width, 'full-width launch');
      else {
        near(action.width, 162, 'compact launch width');
        near(action.right, box(content).right, 'launch on the right');
        near(action.top + action.height / 2, box(launch).top + box(launch).height / 2, 'launch centered');
      }
      if (!tips) {
        near(box(launch).height, action.height, 'no space reserved for disabled tips');
        return;
      }
      const tip = box(find('.tips-card')), message = find('.dashboard-card__text');
      checkInk(message, secondary);
      const [bulb, circles] = find('.tips-card').querySelectorAll(':scope > svg');
      const copy = box(find('.dashboard-card__content'));
      near(box(bulb).width, 19, 'bulb width');
      near(box(circles).width, 18, 'next icon width');
      near(copy.left - tip.left, 46, 'tip text inset');
      near(copy.height, 40, 'two reserved tip lines');
      if (copy.left <= box(bulb).right || copy.right >= box(circles).left) throw Error(width + ': tip text overlaps icons');
      near(tip.left, box(content).left, 'strip at content edge');
      near(tip.height, phone ? 64 : 50, 'strip height');
      if (phone) {
        near(tip.width, box(content).width, 'full-width strip');
        near(action.top - tip.bottom, 12, 'strip above launch');
      } else {
        near(action.left - tip.right, 16, 'strip beside launch');
      }
      if (textStyle(message).fontSize !== '14px' || textStyle(message).lineHeight !== '20px') throw Error(width + ': tip typography');
    }
    const checkFrame = () => {
      for (const edge of phone ? ['left', 'right'] : ['left', 'top', 'right', 'bottom']) near(box(panel)[edge], fullFrame[edge], 'Dashboard frame ' + edge);
      if (phone) {
        const header = box(find('.dashboard-panel-header')), height = doc.defaultView.innerHeight;
        near(header.bottom, box(panel).top, 'header stays attached');
        if (body.scrollHeight > body.clientHeight) {
          near(header.top, 0, 'overflow starts at top');
          near(box(panel).bottom, height, 'overflow fills height');
        } else {
          near(header.top, height - box(content).bottom, 'center header and contents together');
        }
      }
      const brand = textStyle(find('.dashboard-panel-header .header-logo-text'));
      if (brand.fontSize !== textStyle(find('.dashboard-summaries h2')).fontSize || brand.textTransform !== 'none') {
        throw Error(width + ': shuffling title must match GitHub Latest size and preserve configured case');
      }
      // An empty inline block rests on the text baseline. Measure capitals, not line-height.
      const cap = doc.createElement('span');
      cap.style.cssText = 'display:inline-block;height:1cap;vertical-align:baseline';
      find('.header-logo-text').append(cap);
      const icon = box(find('.header-logo-icon'));
      near(box(cap).top + box(cap).height / 2, icon.top + icon.height / 2, 'title capitals centered on brand icon');
      near(icon.width, 22, 'brand icon not squeezed');
      cap.remove();
      near(icon.left, box(content).left, 'logo at content edge');
      near(box(find('.header-settings-button span')).right, box(content).right, 'settings at content edge');
      if (textStyle(panel).outlineStyle !== 'none') throw Error(width + ': unexpected outer frame');
      near(box(content).width, Math.min(960, body.clientWidth - 32), 'content width');
      near(box(content).left - box(body).left - body.clientLeft, (body.clientWidth - box(content).width) / 2, 'content centering');
      near(box(overview).top - box(launch).bottom, 24, 'launch gap');
      if (body.scrollWidth > body.clientWidth + 1) throw Error(width + ': Dashboard overflows horizontally');
    };
    checkFrame();
    checkLaunch();
    // REQ-GITHUB-332 AC7: the two strips share the free height below any guide.
    const latestCard = summaries.querySelector('.stat-card');
    const disconnected = latestCard.cloneNode(true);
    disconnected.querySelector('.stat-card__header').remove();
    disconnected.querySelector('.stat-card__metrics').remove();
    const connect = disconnected.appendChild(doc.createElement('div'));
    connect.innerHTML = '<button class="dashboard-github-card__empty dashboard-github-card__connect"><span>NOT CONNECTED</span><span>CONNECT GITHUB</span></button>';
    latestCard.replaceWith(disconnected);
    const strips = connect.querySelectorAll('span');
    const tip = disconnected.querySelector('.dashboard-guide');
    const center = (box(strips[0]).top + box(strips[1]).bottom) / 2;
    if (tip) near(center, (box(tip).bottom + box(disconnected).bottom) / 2, 'center GitHub action below guide');
    else near(center, (box(disconnected).top + box(disconnected).bottom) / 2, 'center disconnected GitHub Latest');
    disconnected.replaceWith(latestCard);
    // Compare the visible capitals, not the font's line box.
    function checkCapCenter(label, target, description) {
      const cap = doc.createElement('span');
      cap.style.cssText = 'display:inline-block;height:1cap;vertical-align:baseline';
      label.append(cap);
      near(box(cap).top + box(cap).height / 2, box(target).top + box(target).height / 2, description);
      cap.remove();
    }
    const launchLabel = button.firstElementChild;
    checkCapCenter(launchLabel, button, 'NEW SESSION capitals centered in button');
    const mode = doc.createElement('button');
    mode.className = 'session-switcher';
    mode.innerHTML = '<span></span><svg width="18" height="18" fill="currentColor"></svg>';
    const letters = mode.firstElementChild, chevron = mode.lastElementChild;
    find('.header-actions').prepend(mode);
    const reduced = doc.defaultView.matchMedia('(prefers-reduced-motion: reduce)').matches;
    checkInk(find('.header-settings-button span'), primary);
    for (const name of ['header-user-menu', 'header-icon-button operator-activity-trigger']) {
      const action = doc.createElement('button');
      action.className = name;
      mode.after(action);
      checkInk(action, primary);
      action.remove();
    }
    function checkModeSweep(surface, compact) {
      const label = textStyle(letters);
      checkInk(letters, primary);
      const motion = mode.getAnimations({ subtree: true });
      if (reduced) {
        if (motion.length || label.webkitTextFillColor !== label.color) throw Error(width + ': reduced motion needs static readable text');
        return;
      }
      if (motion.length !== 1 || motion[0].effect.target !== letters || motion[0].effect.getTiming().duration !== 9600) throw Error(width + ': expected one mode sweep');
      if (compact ? label.maskImage === 'none' || label.backgroundClip === 'text'
          : label.backgroundClip !== 'text' || label.webkitTextFillColor !== 'rgba(0, 0, 0, 0)') throw Error(width + ': incorrect mode sweep clipping');
      const gradient = label.backgroundImage;
      mode.style.setProperty('--color-accent', surface === 'chat' ? '#38cc99' : '#ffcc33');
      if (label.backgroundImage === gradient) throw Error(width + ': mode sweep ignores accent');
      const sweep = motion[0];
      sweep.pause();
      const sample = fraction => {
        sweep.currentTime = fraction * sweep.effect.getTiming().duration;
        return parseFloat(label.backgroundPositionX);
      };
      const start = sample(0.4), end = sample(0.6);
      if (!(surface === 'chat' ? start < end : start > end)) throw Error(width + ': incorrect accent direction for ' + surface);
    }
    for (const [surface, title] of [['terminal', 'Code Mode'], ['chat', 'Vibe Mode']]) {
      mode.dataset.workspaceMode = surface;
      letters.textContent = title;
      const label = textStyle(letters);
      if (label.fontSize !== '16px' || label.fontWeight !== '600' || label.textTransform !== 'uppercase'
          || doc.defaultView.getComputedStyle(mode, '::before').backgroundImage !== 'none'
          || textStyle(chevron).fill !== textStyle(mode).color) throw Error(width + ': mode label, rim or chevron');
      checkCapCenter(letters, chevron, title + ' centered on chevron');
      checkCapCenter(letters, find('.header-settings-button span'), title + ' centered on header actions');
      checkModeSweep(surface, false);
    }
    chevron.remove();
    mode.classList.add('session-switcher--mobile');
    letters.innerHTML = '<svg width="22" height="22" fill="currentColor"></svg>';
    letters.style.setProperty('--mode-icon', 'url("data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 24 24%22%3E%3Cpath d=%22M2 2H22V22H2Z%22/%3E%3C/svg%3E")');
    for (const surface of ['terminal', 'chat']) {
      mode.dataset.workspaceMode = surface;
      checkModeSweep(surface, true);
      near(box(letters).width, 22, 'compact mode icon width');
      near(box(mode).width, 44, 'compact mode target width');
      if (textStyle(letters.firstElementChild).visibility !== (reduced ? 'visible' : 'hidden')) throw Error(width + ': compact icon fallback');
    }
    mode.remove();
    function checkLaunchLabels(control, labels) {
      const original = control.textContent;
      for (const label of labels) {
        control.textContent = label;
        if (control.innerText !== label.toUpperCase() || control.scrollWidth > control.clientWidth + 1) {
          throw Error(width + ': launch label must fit in uppercase: ' + label);
        }
      }
      control.textContent = original;
    }
    checkLaunchLabels(button, ['+ New Session', 'Update pending', 'Updating', 'Retry upgrade', 'Migrating', 'Migrating 99%', 'Migration halted']);
    button.disabled = true;
    button.dataset.seedUpdate = '';
    checkLaunchLabels(button, ['Update pending', 'Updating']);
    for (const [label, percent] of [['Upgrading', 0], ['Upgrading', 50], ['Upgrading', 100], ['Finalizing', 100]]) {
      button.textContent = label;
      button.style.setProperty('--upgrade-progress', percent + '%');
      const status = textStyle(button);
      const colors = status.backgroundImage.match(/rgb[(][^)]+[)]/g) ?? [];
      if (status.opacity !== '1' || colors.length !== 2 || colors.some(color => luminance(color) > .12)
          || !status.backgroundImage.includes(percent + '%')) {
        throw Error(width + ': seed progress must stay muted through ' + label + ' at ' + percent + '%');
      }
    }
    checkLaunchLabels(button, ['Upgrading', 'Finalizing']);
    button.textContent = 'UPGRADING\\n22/44';
    button.style.setProperty('--upgrade-progress', '50%');
    // REQ-STOR-260 AC6: the label and count share one text fill across both stops.
    function luminance(rgb) {
      if (!rgb.startsWith('rgb(')) throw Error(width + ': expected opaque progress color: ' + rgb);
      const [r, g, b] = rgb.slice(4, -1).split(',').map(channel => {
        const value = Number(channel) / 255;
        return value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4;
      });
      return .2126 * r + .7152 * g + .0722 * b;
    }
    for (const [fill, ink] of [['#fff', '#000'], ['#000', '#fff'], ['#e77129', '#000']]) {
      button.style.setProperty('--dashboard-action-fill', fill);
      button.style.setProperty('--dashboard-action-ink', ink);
      const status = textStyle(button);
      const stops = status.backgroundImage.match(/rgb[(][^)]+[)](?= 50%)/g) ?? [];
      if (status.opacity !== '1' || stops.length !== 2 || stops[0] === stops[1]) {
        throw Error(width + ': expected opaque disabled progress with two colors at 50%: ' + status.backgroundImage);
      }
      const text = luminance(status.webkitTextFillColor);
      for (const stop of stops) {
        const surface = luminance(stop);
        const ratio = (Math.max(text, surface) + .05) / (Math.min(text, surface) + .05);
        if (surface > .12 || !(ratio >= 4.5)) throw Error(width + ': expected muted, readable disabled progress on ' + stop + ': ' + ratio);
      }
    }
    for (const part of ['fill', 'ink']) button.style.removeProperty('--dashboard-action-' + part);
    const countRange = doc.createRange();
    countRange.setStart(button.firstChild, 10);
    countRange.setEnd(button.firstChild, 15);
    const counter = countRange.getBoundingClientRect();
    if (countRange.getClientRects().length !== 1 || counter.top < box(button).top + 20) throw Error(width + ': upgrade count needs its own line');
    near(counter.left + counter.width / 2, box(button).left + box(button).width / 2, 'centered count');
    checkLaunch();
    button.style.removeProperty('--upgrade-progress');
    delete button.dataset.seedUpdate;
    button.disabled = false;
    if (textStyle(button).backgroundImage !== 'none' || textStyle(button).backgroundColor !== 'rgb(7, 91, 153)') throw Error(width + ': restore enabled launch appearance');
    button.replaceChildren(launchLabel);
    const typeSamples = [button, find('.header-logo-text'), find('.stat-card__metric-label')];
    const sizes = typeSamples.map(element => textStyle(element).fontSize);
    for (const [font, family] of [['system', 'system-ui'], ['arial', 'Arial'], ['georgia', 'Georgia'], ['mono', 'monospace']]) {
      doc.documentElement.dataset.brandFont = font;
      if (typeSamples.some((element, index) => !textStyle(element).fontFamily.startsWith(family)
          || textStyle(element).fontSize !== sizes[index]) || body.scrollWidth > body.clientWidth + 1) {
        throw Error(width + ': font override must fit without resizing text: ' + font);
      }
    }
    delete doc.documentElement.dataset.brandFont;
    checkBodyType(typeSamples[2]);
    if (tips) checkRotation();
    if (tips && width === 390) {
      // A 320px phone minus its gutters, with enlarged system text.
      launch.style.width = '288px';
      doc.documentElement.style.fontSize = '20px';
      near(box(find('.dashboard-card__content')).height, 50, 'two enlarged tip lines');
      checkRotation();
      doc.documentElement.style.removeProperty('font-size');
      launch.style.removeProperty('width');
      checkRotation();
    }
    const agent = doc.createElement('div');
    agent.className = 'create-session-dialog create-session-dialog--agent';
    agent.style.boxSizing = 'border-box';
    agent.innerHTML = '<div class="csd-section"><div class="csd-section-header">New session<button aria-label="Close new session">×</button></div>'
      + '<div class="csd-agents session-agent-choices"><button class="csd-agent-btn"><span class="csd-agent-icon">π</span>'
      + '<span class="csd-agent-info"><span class="csd-agent-label">Pi</span><span class="csd-agent-desc">Minimal, extensible coding harness</span></span></button></div></div>';
    doc.body.append(agent);
    if (phone) {
      const style = textStyle(agent);
      const reduced = doc.defaultView.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (reduced ? parseFloat(style.animationDuration) > 0.001 : style.animationName !== 'csd-slide-up') {
        throw Error(width + ': agent sheet motion preference');
      }
      for (const animation of agent.getAnimations()) animation.finish();
    }
    const close = agent.querySelector('[aria-label="Close new session"]');
    if ((box(close).height > 0) !== phone || (box(close.parentElement).height > 0) !== phone) {
      throw Error(width + ': only the phone sheet should expose the Close control');
    }
    const description = agent.querySelector('.csd-agent-desc');
    if (box(agent).width > width || (!phone && box(agent).width <= box(button).width)
        || description.scrollWidth > description.clientWidth + 1 || agent.scrollWidth > agent.clientWidth + 1
        || textStyle(agent).backgroundColor !== 'rgba(25, 31, 35, 0.9)' || textStyle(agent).opacity !== '1') {
      throw Error(width + ': agent picker width, text wrapping or backing');
    }
    agent.style.setProperty('max-height', '240px', 'important');
    const agents = agent.querySelector('.csd-agents');
    agents.innerHTML = agents.innerHTML.repeat(7);
    agents.scrollTop = agents.scrollHeight;
    if (!agents.scrollTop || box(agents.lastElementChild).bottom > box(agent).bottom + 1) {
      throw Error(width + ': final agent unreachable');
    }
    agent.remove();
    if (phone) {
      const recovery = doc.createElement('button');
      recovery.className = 'dashboard-new-session-btn dashboard-recovery-btn';
      button.after(recovery);
      near(box(button).width, box(content).width, 'recovery does not squeeze the launch action');
      if (box(recovery).top < box(button).bottom) throw Error(width + ': recovery overlaps launch');
      recovery.remove();
    }
    if (wide) {
      near(box(summaries.firstElementChild).top, box(summaries.lastElementChild).top, 'empty summary row');
      near(box(summaries.lastElementChild).left - box(summaries.firstElementChild).right, 24, 'empty summary gap');
    }
    summaries.insertAdjacentHTML('beforebegin', '<section class="dashboard-sessions-section"><div class="dashboard-session-heading"><h2>Recent Sessions</h2></div>'
      + '<div class="dashboard-session-frame">' + guide('Open or resume a session.\\nUse its menu for options.')
      + '<div class="dashboard-session-list" role="region" aria-label="Recent Sessions"></div></div></section>');
    const frame = find('.dashboard-session-frame'), list = find('.dashboard-session-list');
    const sessionGuide = frame.querySelector('.dashboard-guide');
    const pairedGrid = !phone && box(content).width > 29.0625 * parseFloat(textStyle(doc.documentElement).fontSize);
    const capacity = pairedGrid ? 4 : 3;
    for (const count of [1, 2, 3, 4, 5, 6, 8]) {
      list.innerHTML = card.repeat(count);
      presentation.fitRecentSessions(list);
      if (pairedGrid) {
        const first = box(list.firstElementChild);
        if (count === 1) {
          near(box(frame).width, box(summaries.firstElementChild).width, 'one session matches the left summary');
          near(first.width, list.clientWidth, 'no empty cell beside a single session');
        } else {
          const second = box(list.children[1]);
          near(first.top, second.top, 'first pair shares a row');
          near(first.width, second.width, 'equal session columns');
          near(first.right, second.left, 'contiguous session columns');
        }
        if (count <= capacity) near(box(list).bottom, box(list.lastElementChild).bottom, 'no reserved session rows');
        if (count >= 3) near(box(list.children[2]).left, first.left, 'third session starts on the left');
        if (count === 6) near(box(list.children[5]).top, box(list.children[4]).top, 'paired preview');
      }
      if (phone) {
        checkFrame();
        if (count === 1) {
          const viewport = doc.defaultView.frameElement;
          viewport.style.height = '1100px';
          checkFrame();
          viewport.style.height = '844px';
        }
      }
      if (wide && count === 1) checkSessionCard(list.firstElementChild);
      if (count === capacity + 1) list.tabIndex = 0;
      if (box(summaries).top < box(frame).bottom) throw Error(width + ': summaries overlap the session list');
      if (textStyle(frame).borderTopStyle !== 'solid' || list.clientTop || textStyle(list.firstElementChild).borderLeftStyle !== 'none') throw Error(width + ': expected one session frame');
      for (const label of [list.querySelector('.session-stat-card__name'), find('.dashboard-github-card__link'), summaries.lastElementChild.querySelector('.stat-card__title')]) {
        if (textStyle(label).textTransform !== 'uppercase' || textStyle(label).fontWeight !== '400') throw Error(width + ': card title hierarchy');
      }
      if (textStyle(find('.dashboard-session-heading h2')).textTransform !== 'uppercase') throw Error(width + ': section title case');
      if (wide) {
        for (const row of list.children) near(box(row).height, 124, 'session row height');
      }
      if ((list.scrollHeight > list.clientHeight) !== (count > capacity)) throw Error(width + ': unexpected session overflow for ' + count);
      if (count > capacity) {
        const preview = box(list).bottom - box(list.children[capacity]).top;
        near(preview, 42, 'next session row preview');
        scrollToEnd(list, list.lastElementChild, sessionGuide);
      }
    }
    function checkDivider(first, second) {
      const divider = () => doc.defaultView.getComputedStyle(second, '::before');
      const switcher = second.closest('.session-dropdown');
      function checkAccent(state) {
        const style = divider();
        if (style.height !== '3px' || style.backgroundColor !== 'rgb(9, 9, 11)') throw Error(width + ': missing dark separator during ' + state);
      }
      function checkOrdinary() {
        const style = divider();
        // Dashboard paints ordinary dividers on the preceding row, the picker on the following card.
        const visibleLine = style.height === '1px' && style.backgroundColor === 'rgba(255, 255, 255, 0.09)';
        if (switcher ? !visibleLine : style.height !== '0px') {
          throw Error(width + ': missing ordinary divider for ' + first.dataset.status + ' then ' + second.dataset.status);
        }
      }
      for (const state of ['running', 'stopping']) {
        first.dataset.status = state;
        second.dataset.status = 'running';
        checkAccent(state);
        second.dataset.status = 'stopped';
        checkOrdinary();
        first.dataset.status = 'stopped';
        second.dataset.status = state;
        checkOrdinary();
      }
      second.dataset.status = 'running';
      const notice = doc.createElement('div');
      notice.className = 'session-stat-card__shutdown-notice';
      first.append(notice);
      checkAccent('consolidation');
      first.classList.add('session-stat-card--recovery');
      checkOrdinary();
      first.classList.remove('session-stat-card--recovery');
      notice.remove();
      first.dataset.status = 'running';
    }
    if (pairedGrid) {
      const side = doc.defaultView.getComputedStyle(list.children[1], '::after');
      if (side.width !== '3px' || side.backgroundColor !== 'rgb(9, 9, 11)') throw Error(width + ': missing dark column separator');
      const viewport = doc.defaultView.frameElement;
      for (const rotated of [640, width]) {
        viewport.style.width = rotated + 'px';
        presentation.fitRecentSessions(list);
        near(box(list).bottom - box(list.children[rotated === 640 ? 3 : 4]).top, 42, 'preview after rotation');
      }
    }
    checkDivider(list.firstElementChild, list.children[pairedGrid ? 2 : 1]);
    function checkSessionCard(row) {
      const originalHeight = box(row).height;
      const piIcon = row.querySelector('.stat-card__icon svg');
      const summaryIcon = summaries.querySelector('.stat-card__icon');
      near(box(piIcon).width, box(summaryIcon).width, 'Pi and summary icon width');
      near(box(piIcon).height, box(summaryIcon).height, 'Pi and summary icon height');
      checkInk(piIcon, textStyle(row).color);
      const dot = row.querySelector('.session-stat-card__dot');
      for (const ink of ['#000', '#fff']) {
        row.style.setProperty('--dashboard-action-fill', ink === '#000' ? '#ffdd00' : '#075b99');
        const style = textStyle(dot);
        if (style.backgroundColor !== 'rgb(0, 224, 67)' || style.outlineColor !== 'rgb(16, 34, 21)' || style.outlineWidth !== '2px') {
          throw Error(width + ': active green must remain distinct on both light and dark accents');
        }
        row.style.setProperty('--dashboard-action-ink', ink);
        checkInk(piIcon, textStyle(row).color);
        // REQ-VAULT-037 AC4: only Dashboard cards carry the available Vault action.
        if (row.parentElement === list) {
          const vault = doc.createElement('div');
          vault.className = 'session-stat-card__vault';
          vault.innerHTML = '<div class="header-vault-button-wrap"><button class="header-vault-button header-vault-button--available" aria-disabled="false">'
            + '<svg fill="currentColor" width="20" height="20"></svg></button></div>';
          dot.before(vault);
          if (textStyle(vault.querySelector('svg')).fill !== textStyle(row.querySelector('.session-stat-card__name')).color) {
            throw Error(width + ': available Vault icon must match the running card text on ' + ink + ' foreground');
          }
          vault.remove();
        }
      }
      row.style.removeProperty('--dashboard-action-ink');
      row.style.removeProperty('--dashboard-action-fill');
      if (wide) {
        near(originalHeight, 124, 'wide card height');
        for (const detail of row.querySelectorAll('.session-stat-card__details strong')) {
          const label = doc.createRange();
          label.selectNodeContents(detail.parentElement.firstChild);
          near(box(detail).left - label.getBoundingClientRect().right, 12, 'resume detail gap');
        }
        for (const value of row.querySelectorAll('.stat-card__metric-value')) {
          near(box(value).left - box(value.previousElementSibling).right, 12, 'label to value gap');
        }
      }
      const metrics = row.querySelector('.stat-card__metrics');
      const values = metrics.querySelectorAll('.stat-card__metric-value');
      const details = row.querySelector('.session-stat-card__details');
      const reference = summaries.querySelector('.stat-card__metric-label');
      for (const text of row.querySelectorAll('.stat-card__metric-label, .stat-card__metric-value, .session-stat-card__details span, .session-stat-card__details strong')) {
        if (textStyle(text).fontSize !== textStyle(reference).fontSize) throw Error(width + ': session text must match GitHub Latest');
      }
      const icon = box(reference.querySelector('svg'));
      for (const svg of metrics.querySelectorAll('svg')) {
        if (box(svg).width !== icon.width || box(svg).height !== icon.height) throw Error(width + ': session icon size must match GitHub Latest');
      }
      const body = metrics.parentElement;
      const top = box(body).top;
      const bottom = box(details).bottom;
      const notice = doc.createElement('div');
      notice.className = 'session-stat-card__shutdown-notice';
      const menu = row.querySelector('.session-stat-card__menu-trigger');
      const menuLeft = box(menu).left;
      const menuTop = box(menu).top;
      if (box(values[2]).right - box(metrics).left < box(metrics).width * 0.9) throw Error(width + ': unused card width');
      for (const item of metrics.querySelectorAll('.stat-card__metric-label, svg, .stat-card__metric-value')) {
        checkInk(item, textStyle(row).color);
      }
      const activeColor = textStyle(row).backgroundColor;
      row.dataset.status = 'stopping';
      if (textStyle(row).backgroundColor !== activeColor) throw Error(width + ': stopping lost its accent');
      checkInk(piIcon, textStyle(row).color);
      row.dataset.status = 'stopped';
      if (textStyle(row).backgroundColor === activeColor) throw Error(width + ': no running accent');
      checkInk(piIcon, textStyle(summaryIcon).color);
      checkInk(row.querySelector('.session-stat-card__name'), primary);
      for (const label of details.children) {
        checkInk(label, primary);
        checkInk(label.querySelector('strong'), secondary);
      }
      for (const value of values) {
        checkInk(value.previousElementSibling, primary);
        checkInk(value.previousElementSibling.querySelector('svg'), primary);
        checkInk(value, secondary);
      }
      body.replaceWith(notice);
      details.remove();
      for (const message of ['Memory consolidation pending', 'Consolidating memory', 'Final save unconfirmed', 'Shutting down', 'Memory consolidation failed']) {
        const failed = message.endsWith('failed');
        if (failed) {
          row.classList.add('session-stat-card--recovery');
          row.insertAdjacentHTML('beforeend', '<button class="session-stat-card__retry">Retry</button>');
        }
        const accented = textStyle(row).backgroundColor === activeColor;
        checkInk(piIcon, accented ? textStyle(row).color : textStyle(summaryIcon).color);
        if (accented === failed) throw Error(width + ': incorrect accent for ' + message);
        if (row.parentElement === list && list.childElementCount === 1) near(box(list).height, box(row).height, 'single card grows with its contents');
        notice.innerHTML = message.split(' ').map(word => '<span>' + word + '</span>').join('');
        near(box(menu).left, menuLeft, 'menu stays aligned');
        near(box(row).height, originalHeight, message + ' card height');
        near(box(menu).top, menuTop, 'header stays aligned');
        if (failed) {
          const retry = row.querySelector('.session-stat-card__retry');
          const title = textStyle(row.querySelector('.session-stat-card__name'));
          const style = textStyle(retry);
          near(box(retry).height, 44, 'Retry height');
          near(box(retry).width, row.clientWidth, 'Retry spans the card');
          near(box(retry).bottom, box(row).top + row.clientTop + row.clientHeight, 'Retry flush with bottom');
          if (box(notice).bottom > box(retry).top + 1 || style.backgroundColor !== activeColor
              || style.fontSize !== title.fontSize || style.fontWeight !== title.fontWeight || style.textTransform !== 'uppercase') {
            throw Error(width + ': Retry must sit below the message with the action accent and title type');
          }
        } else {
          near(box(notice).top, top, 'message replaces resources');
          near(box(notice).bottom, bottom, 'message replaces resume details');
        }
        if (notice.scrollWidth > notice.clientWidth + 1 || notice.scrollHeight > notice.clientHeight + 1
            || parseFloat(textStyle(notice).fontSize) < 16 || textStyle(notice).backgroundColor !== 'rgba(0, 0, 0, 0)') {
          throw Error(width + ': backed, clipped or undersized ' + message);
        }
      }
      row.querySelector('.session-stat-card__retry').remove();
      row.classList.remove('session-stat-card--recovery');
      notice.replaceWith(body, details);
      row.dataset.status = 'running';
    }
    checkSessionCard(list.firstElementChild);
    const picker = doc.createElement('div');
    picker.className = 'session-dropdown session-dropdown--code session-dropdown--' + (phone ? 'bottom-sheet' : 'popover');
    picker.style.cssText = 'position:fixed;top:0;bottom:auto;left:0;box-sizing:border-box';
    picker.innerHTML = '<div class="session-dropdown__list">' + ('<div class="session-dropdown__selectable-card">' + card + '</div>').repeat(2) + '</div>';
    doc.body.append(picker);
    const create = doc.createElement('button');
    create.className = 'session-dropdown__new-session';
    create.style.transition = 'none'; // Compare both steady-state colors on the same button.
    const sessionHeading = doc.createElement('h2');
    sessionHeading.className = 'session-dropdown__title';
    sessionHeading.textContent = 'Sessions';
    picker.prepend(sessionHeading, create);
    const checkSwitcher = () => {
      const surface = textStyle(picker);
      if (surface.backgroundColor !== 'rgba(25, 31, 35, 0.9)' || surface.borderTopColor !== 'rgb(83, 101, 109)'
          || surface.opacity !== '1' || surface.paddingLeft !== '12px' || box(sessionHeading).height !== 56) throw Error(width + ': inconsistent session surface');
      const handle = doc.defaultView.getComputedStyle(picker, '::before');
      if (phone && (handle.width !== '36px' || handle.height !== '4px' || surface.borderTopLeftRadius !== '12px')) {
        throw Error(width + ': missing switcher sheet handle or radius');
      }
    };
    checkSwitcher();
    checkLaunchLabels(create, ['New Session', 'Updating', 'Update pending']);
    // REQ-TERM-051: Vibe uses the dashed launcher, not Code's filled picker toggle.
    picker.classList.remove('session-dropdown--code');
    checkSwitcher();
    create.innerHTML = '<svg width="16" height="16" fill="currentColor"></svg><span>New Session</span>';
    const nameStyle = textStyle(picker.querySelector('.session-stat-card__name'));
    const launchStyle = textStyle(create.lastElementChild);
    if (launchStyle.color !== primary || textStyle(create.firstElementChild).fill !== primary
        || launchStyle.fontSize !== nameStyle.fontSize || launchStyle.fontSize !== '14px'
        || launchStyle.fontFamily !== nameStyle.fontFamily || create.scrollWidth > create.clientWidth + 1) {
      throw Error(width + ': Vibe New Session must match the white session labels');
    }
    // A long Vibe history must scroll inside the panel, including its bottom padding.
    const history = picker.cloneNode(true);
    history.style.cssText = 'animation:none;box-sizing:border-box';
    if (!phone) {
      history.style.top = '146px';
      history.style.right = '8px';
      history.style.maxHeight = (doc.defaultView.innerHeight - 154) + 'px';
    }
    const historyList = history.querySelector('.session-dropdown__list');
    for (let i = 0; i < 20; i++) historyList.append(historyList.firstElementChild.cloneNode(true));
    doc.body.append(history);
    presentation.fitRecentSessions(historyList, history);
    const nextRow = historyList.children[3];
    near(box(nextRow).top, box(historyList.children[2]).bottom, 'fourth switcher card follows the third');
    const available = phone ? 0.6 * doc.defaultView.innerHeight : doc.defaultView.innerHeight - 154;
    near(box(history).height, Math.min(available, box(nextRow).top - box(history).top + 42 + history.clientTop), 'switcher preview respects available height');
    scrollToEnd(history, historyList.lastElementChild);
    if (box(history).bottom > doc.defaultView.innerHeight) throw Error(width + ': clipped Vibe history panel');
    history.remove();
    const switchList = picker.querySelector('.session-dropdown__list');
    const current = switchList.firstElementChild.firstElementChild;
    const neighbor = switchList.lastElementChild;
    function checkCurrentOutline(row, gap) {
      row.classList.add('session-stat-card--active');
      const marker = doc.defaultView.getComputedStyle(row, '::after');
      if (marker.top !== gap || marker.bottom !== '0px' || marker.left !== '0px' || marker.right !== '0px'
          || marker.pointerEvents !== 'none' || marker.content === 'none') {
        throw Error(width + ': current workspace outline must start below the divider and cover the full card');
      }
      for (const edge of ['Top', 'Right', 'Bottom', 'Left']) {
        if (marker['border' + edge + 'Width'] !== '1px' || marker['border' + edge + 'Color'] !== textStyle(row).color) {
          throw Error(width + ': missing current workspace outline at ' + edge);
        }
      }
      const rim = textStyle(switchList);
      for (const side of ['Top', 'Bottom']) {
        const exposed = row.parentElement === (side === 'Top' ? switchList.firstElementChild : switchList.lastElementChild);
        for (const corner of [side + 'Left', side + 'Right']) {
          const radius = 'border' + corner + 'Radius';
          const inner = parseFloat(rim[radius]) - parseFloat(rim.borderLeftWidth);
          if (inner <= 0 || parseFloat(marker[radius]) !== (exposed ? inner : 0)) {
            throw Error(width + ': current outline must follow the list at ' + corner + ', got ' + marker[radius]);
          }
        }
      }
      row.classList.remove('session-stat-card--active');
    }
    for (const code of [false, true]) {
      picker.classList.toggle('session-dropdown--code', code);
      neighbor.remove();
      checkCurrentOutline(current, '0px');
      if (pairedGrid) {
        near(box(switchList).width, box(summaries.firstElementChild).width, 'one switcher card matches Dashboard');
        near(box(switchList).left, box(create).left, 'one card starts on the left');
      }
      switchList.append(neighbor);
      checkCurrentOutline(current, '0px');
      checkCurrentOutline(neighbor.firstElementChild, '3px');
      near(box(neighbor).top, box(current).bottom, 'switcher stacks cards without gaps');
      near(box(neighbor).left, box(current).left, 'one switcher column');
      near(box(current).width, box(list.firstElementChild).width, 'Dashboard and picker card widths');
      near(box(current).height, box(list.firstElementChild).height, 'Dashboard and picker card heights');
      if (width === 797) {
        // Enlarged tablet text stacks the Dashboard without switching to the phone sheet.
        const root = doc.documentElement;
        const original = root.style.fontSize;
        root.style.fontSize = '21px';
        const stacked = box(list.firstElementChild).width;
        const fullWidth = list.clientWidth;
        const multiple = box(current).width;
        neighbor.remove();
        const single = box(current).width;
        switchList.append(neighbor);
        root.style.fontSize = original;
        near(stacked, fullWidth, 'scaled Dashboard uses one full column');
        near(multiple, stacked, 'scaled switcher matches stacked Dashboard');
        near(single, stacked, 'scaled solitary card matches stacked Dashboard');
      }
    }
    checkSessionCard(current);
    create.remove();
    neighbor.after(neighbor.cloneNode(true));
    const nextCard = neighbor.firstElementChild;
    checkDivider(current, nextCard);
    checkCurrentOutline(nextCard, '3px');
    current.dataset.status = 'stopped';
    checkCurrentOutline(nextCard, '1px');
    current.dataset.status = 'running';
    checkCurrentOutline(current, '0px');
    picker.remove();
    const [latest, usage] = summaries.children;
    near(box(latest).width, box(usage).width, 'summary widths');
    near(box(latest).height, box(usage).height, 'summary heights');
    if (sessionGuide && box(sessionGuide).bottom > box(list).top + 1) throw Error(width + ': guide overlaps session rows');
    if (pairedGrid) {
      near(box(frame).width, box(content).width, 'two columns use the available width');
      near(box(latest).top, box(usage).top, 'summaries below the grid');
    }
    if (body.scrollHeight > body.clientHeight) scrollToEnd(body, usage);

    // An overflowing phone and the larger shared frames stay put when Code adds browsers.
    const before = box(button), overviewTop = box(overview).top;
    if (phone) near(box(usage).top - box(latest).bottom, 24, 'stacked summary gap');
    near(box(list.children[pairedGrid ? 2 : 1]).top - box(list.firstElementChild).bottom, 0, 'contiguous session rows');
    for (const section of [latest, usage]) {
      const tile = section.querySelector('.stat-card'), row = tile.querySelector('.stat-card__metric');
      checkInk(section.querySelector('h2'), primary);
      checkInk(tile.querySelector('.stat-card__title'), primary);
      checkInk(row.firstElementChild, primary);
      checkInk(row.lastElementChild, secondary);
      near(box(tile).top - box(section.querySelector('h2')).bottom, 12, 'summary heading clearance');
      near(box(row.firstElementChild).left - box(tile).left, 17, 'summary border and inset');
      near(box(tile).right - box(row.lastElementChild).right + parseFloat(textStyle(row.lastElementChild).paddingRight), 17, 'aligned value inset');
      near(box(row.nextElementSibling.firstElementChild).top - box(row.firstElementChild).top, 36, 'summary row pitch');
    }
    function checkBodyType(element) {
      if (!textStyle(element).fontFamily.includes('JetBrains Mono')) throw Error(width + ': wrong Dashboard family for ' + element.className);
      if (textStyle(element).fontSize !== '14px') throw Error(width + ': expected 14px for ' + element.className + ', got ' + textStyle(element).fontSize);
    }
    for (const element of overview.querySelectorAll('.stat-card__title, .stat-card__metric-label, .stat-card__metric-value')) checkBodyType(element);
    content.insertAdjacentHTML('beforeend', '<div class="dashboard-browsers"' + (phone ? ' data-layout="flip"' : '') + '>'
      + '<div class="panel-flip-face panel-flip-face--github" data-active="false"><div class="dashboard-browser-heading"><h2>GitHub Browser</h2>'
      + (phone ? '<button class="icon-button">Flip</button>' : '') + '</div>'
      + '<div class="github-panel">' + guide('Select visibility or size\\nto clone into a session.')
      + '<div class="github-connected-header"><a class="github-connected-login"><svg width="16" height="16" aria-hidden="true"></svg>OctoCat</a><div class="github-connected-actions">'
      + ['Search', 'Sync', 'Disconnect'].map(title => '<button class="icon-button" title="' + title + '"></button>').join('') + '</div></div>'
      + '<div class="github-repo-list"><div class="github-repo-rows">' + rows.repo + '</div></div></div></div>'
      + '<div class="panel-flip-face panel-flip-face--storage" data-active="true"><div class="dashboard-browser-heading"><h2>Storage Browser</h2>'
      + (phone ? '<button class="icon-button">Flip</button>' : '') + '</div>'
      + '<div class="storage-browser">' + guide('Open a folder to see\\nfile counts and sizes.')
      + '<div class="storage-browser-header"><nav class="storage-breadcrumbs"><button class="breadcrumb-item breadcrumb-home">~/</button></nav>'
      + '<div class="storage-actions"></div></div><div class="storage-drop-zone">' + rows.folder + rows.file.repeat(19)
      + '</div></div></div></div>');
    const browsers = find('.dashboard-browsers'), [github, storage] = browsers.children;
    const breadcrumbs = find('.storage-breadcrumbs');
    if (width === 390 || width === 797 || width === 1440) {
      breadcrumbs.insertAdjacentHTML('beforebegin', '<button class="storage-icon-btn" title="Go up">&uarr;</button>');
      breadcrumbs.insertAdjacentHTML('beforeend', '<span class="breadcrumb-separator">/</span><button class="breadcrumb-item" aria-current="location">Projects</button>');
    }
    const accent = 'rgb(246, 180, 39)';
    content.style.setProperty('--color-accent', accent);
    checkInk(breadcrumbs.firstElementChild, accent);
    if (breadcrumbs.children.length > 1) checkInk(breadcrumbs.lastElementChild, primary);
    for (const section of summaries.children) {
      checkInk(section.querySelector('.stat-card__icon'), accent);
      checkInk(section.querySelector('.stat-card__title'), primary);
      checkInk(section.querySelector('.stat-card__metric-label svg'), secondary);
    }
    const actions = find('.storage-actions');
    // Match StorageToolbar's normal action row, including its two separators.
    for (const title of ['Sync now', '', 'Show Hidden Items', 'Selection mode', '', 'New Folder', 'Upload', 'Refresh']) {
      actions.insertAdjacentHTML('beforeend', title ? '<button class="storage-icon-btn" title="' + title + '"></button>'
        : '<div class="storage-toolbar-separator"></div>');
    }
    checkFrame();
    near(box(button).top, before.top, 'New Session top in Code');
    near(box(overview).top, overviewTop, 'overview top in Code');
    checkLaunch();
    if (tips) checkRotation();
    for (const title of content.querySelectorAll('h2')) {
      const style = textStyle(title);
      if (style.fontSize !== '16px' || style.fontWeight !== '600' || style.textTransform !== 'uppercase') throw Error(width + ': section typography for ' + title.textContent);
    }
    const latestLogin = textStyle(find('.dashboard-github-card__link'));
    const browserLogin = textStyle(find('.github-connected-login'));
    for (const role of ['fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'color', 'textTransform', 'letterSpacing']) {
      if (latestLogin[role] !== browserLogin[role]) throw Error(width + ': different GitHub profile ' + role);
    }
    const heading = storage.querySelector('h2');
    near(box(heading).top - box(overview).bottom, 24, 'browser title gap');
    near(box(find('.storage-browser')).top - box(heading).bottom, 12, 'browser heading clearance');
    if (phone) {
      const flip = box(storage.querySelector('.icon-button'));
      near(flip.width, 44, 'flip target width');
      near(flip.height, 44, 'flip target height');
      if (flip.top < box(overview).bottom || flip.bottom > box(find('.storage-browser')).top + 1) throw Error(width + ': flip target overlaps a card');
    }
    function checkGuide(owner) {
      if (!tips) return;
      const help = owner.querySelector(':scope > .dashboard-guide');
      const range = doc.createRange();
      range.selectNodeContents(help);
      const text = range.getBoundingClientRect(), style = textStyle(help);
      checkBodyType(help);
      checkInk(help, secondary);
      if (style.lineHeight !== '20px' || style.fontWeight !== '400' || style.backgroundImage !== 'none'
          || text.height < 30 || text.height > 41 || textStyle(owner).overflowX === 'hidden' || text.left < box(owner).left + 16 || text.bottom > box(help).bottom + 1) {
        throw Error(width + ': guide must fit two lines inside ' + owner.className + ', got ' + text.height + 'px of text');
      }
      near(box(owner).right - text.right, 17, 'right-aligned guide inset');
      const border = () => doc.defaultView.getComputedStyle(help, '::before').backgroundImage;
      const original = border();
      owner.style.setProperty('--dashboard-action-fill', '#cc6633');
      const themed = border();
      owner.style.removeProperty('--dashboard-action-fill');
      if (original === themed || !themed.includes('rgb(204, 102, 51)') || !themed.includes('53.2%')) throw Error(width + ': guide border does not follow accent');
    }
    for (const owner of [frame, latest.querySelector('.stat-card'), usage.querySelector('.stat-card'), find('.storage-browser')]) checkGuide(owner);
    function checkMetadata(group) {
      for (const cell of group.children) { checkBodyType(cell); checkInk(cell, secondary); }
      near(box(group.parentElement).right - box(group).right, 16, 'metadata right inset');
      checkCompactMetadata(group, width);
    }
    const files = find('.storage-drop-zone'), repos = find('.github-repo-rows');
    near(box(files.firstElementChild).height, 44, 'Storage folder height');
    near(box(files.lastElementChild).height, 44, 'Storage file height');
    for (const selector of ['.storage-item-folder-meta', '.storage-item-name', '.storage-item--file .storage-item-size']) checkBodyType(find(selector));
    checkInk(find('.github-repo-name'), primary);
    checkInk(find('.storage-item-name'), primary);
    checkInk(find('.storage-item-folder-meta'), primary);
    checkInk(find('.storage-item--file .storage-item-size'), secondary);
    checkMetadata(find('.storage-folder-totals'));
    checkMetadata(find('.storage-item-details'));
    if (phone) {
      if (box(github).height || box(storage).height > doc.defaultView.innerHeight * 0.75 + 1) {
        throw Error(width + ': only the active browser should fit within 75% of the phone viewport');
      }
    } else {
      const githubPanel = box(find('.github-panel')), storagePanel = box(find('.storage-browser'));
      near(githubPanel.width, storagePanel.width, 'browser widths');
      near(githubPanel.top, storagePanel.top, 'browser tops');
      near(box(files).height, 264, 'Storage list cap');
      if (githubPanel.height >= storagePanel.height) throw Error(width + ': short GitHub browser must not stretch to Storage height');
    }
    scrollToEnd(files, files.lastElementChild, storage.querySelector('.dashboard-guide'));
    scrollToEnd(body, storage);
    verifyStorageBrowserControls(find('.storage-browser'), breadcrumbs, width);
    if (phone) {
      storage.dataset.active = 'false';
      github.dataset.active = 'true';
      if (box(storage).height || !box(github).height) throw Error(width + ': cannot switch to GitHub');
    }
    checkGuide(find('.github-panel'));
    const login = find('.github-connected-login'), mark = login.firstElementChild;
    checkInk(mark, accent);
    checkInk(login, primary);
    const nameRange = doc.createRange();
    nameRange.selectNodeContents(login.lastChild);
    near(nameRange.getBoundingClientRect().left - box(mark).right, 8, 'GitHub icon before username');
    near(box(mark).width, box(latest.querySelector('.stat-card__icon')).width, 'matching GitHub icon size');
    content.style.removeProperty('--color-accent');
    const link = find('.github-repo-name'), clone = find('.github-repo-clone-btn');
    near(box(repos.firstElementChild).height, 44, 'GitHub row height');
    near(box(clone).height, 44, 'metadata hit target');
    checkBodyType(link);
    checkMetadata(clone);
    clone.style.setProperty('--color-accent', accent);
    for (const visibility of ['private', 'internal', 'public']) {
      clone.firstElementChild.textContent = visibility;
      clone.firstElementChild.dataset.visibility = visibility;
      checkInk(clone.firstElementChild, visibility === 'public' ? secondary : accent);
      checkInk(clone.children[1], secondary);
      checkInk(clone.lastElementChild, secondary);
    }
    clone.style.removeProperty('--color-accent');
    if (link.scrollWidth > link.clientWidth + 1) throw Error(width + ': short repository name truncated');
    link.firstElementChild.textContent = 'a-long-repository-name-'.repeat(5) + 'suffix';
    if (link.scrollWidth <= link.clientWidth || textStyle(link).textOverflow !== 'ellipsis' || textStyle(link).direction !== 'rtl'
        || box(link).right > box(clone).left || repos.scrollWidth > repos.clientWidth + 1) throw Error(width + ': repository suffix must fit beside clone');
    repos.innerHTML += rows.repo.repeat(16);
    if (!phone) near(box(repos).height, 264, 'GitHub list cap');
    else if (box(github).height > doc.defaultView.innerHeight * 0.75 + 1) throw Error(width + ': GitHub exceeds phone height cap');
    scrollToEnd(repos, repos.lastElementChild, github.querySelector('.dashboard-guide'));
    browsers.remove();
    near(box(button).top, before.top, 'New Session top on Vibe return');
    near(box(overview).top, overviewTop, 'overview top on Vibe return');
    checkLaunch();
  }
  function verifyStorageBrowserControls(side, breadcrumbs, width) {
    const fits = (hit, bounds) => hit.width > 0 && hit.height > 0 && hit.left >= bounds.left && hit.right <= bounds.right &&
      hit.top >= bounds.top && hit.bottom <= bounds.bottom;
    const verifyToolbar = () => {
      const browser = side.getBoundingClientRect();
      for (const action of side.querySelectorAll('.storage-icon-btn')) {
        if (!fits(action.getBoundingClientRect(), browser)) throw Error(width + ': Storage browser clips ' + action.title);
      }
    };
    verifyToolbar();
    const current = breadcrumbs.querySelector('[aria-current="location"]');
    if (current) {
      breadcrumbs.scrollLeft = breadcrumbs.scrollWidth;
      const rail = breadcrumbs.getBoundingClientRect();
      if (!fits(rail, side.getBoundingClientRect()) || !fits(current.getBoundingClientRect(), rail)) {
        throw Error(width + ': Storage browser clips a short current-folder breadcrumb');
      }
      current.textContent = 'Long folder name '.repeat(12).trim();
      const end = breadcrumbs.scrollWidth - breadcrumbs.clientWidth;
      breadcrumbs.scrollLeft = end;
      const longRail = breadcrumbs.getBoundingClientRect();
      const longName = current.getBoundingClientRect();
      const { overflowX } = breadcrumbs.ownerDocument.defaultView.getComputedStyle(breadcrumbs);
      if (!['auto', 'scroll'].includes(overflowX)) throw Error(width + ': Storage breadcrumb rail must allow user scrolling');
      if (!fits(longRail, side.getBoundingClientRect()) || longName.width <= longRail.width || end <= 0 ||
          Math.abs(breadcrumbs.scrollLeft - end) > 1 || Math.abs(longName.right - longRail.right) > 1) {
        throw Error(width + ': Storage browser cannot reveal the end of an overflowing folder name');
      }
      verifyToolbar();
      breadcrumbs.scrollLeft = 0;
      const ancestor = breadcrumbs.querySelector('button');
      if (!fits(ancestor.getBoundingClientRect(), breadcrumbs.getBoundingClientRect())) {
        throw Error(width + ': Storage browser cannot scroll back to the ancestor breadcrumb');
      }
    }
  }
  async function verifyQuestionnaireDismissal() {
    // Start the separate watchdog before mounting cards with real expiry timers.
    await fetch('/fixture-dismissal', { method: 'POST' });
    const url = location.href;
    history.replaceState(null, '', '/api/pi-web/questionnaire-fixture/');
    const view = document.body.appendChild(document.createElement('chat-view'));
    view.style.cssText = 'height: 160px; width: 360px';
    const originalMatchMedia = window.matchMedia;
    try {
      const token = '10000000-0000-4000-8000-000000000001';
      const title = 'Choose a name.\\n\\nType your answer:';
      const answered = (dialogId, codeflareQuestionId) => ({ dialog: { dialogId, kind: 'input', title, codeflareQuestionId },
        reason: 'answered', answer: 'Fixture answer' });
      const ordinary = answered('ordinary');
      ordinary.dialog.title = 'Name this workspace';
      const outcome = answered('questionnaire', token);
      view.onDismissClosedDialog = id => { view.closedDialogs = view.closedDialogs.filter(row => row.dialog.dialogId !== id); };
      view.closedDialogs = [ordinary, outcome];
      await view.updateComplete;
      const transcript = view.shadowRoot.querySelector('.chat');
      transcript.style.overflowAnchor = 'none';
      const history = document.createElement('div');
      history.style.height = '320px';
      transcript.prepend(history);
      const cards = () => [...transcript.querySelectorAll('extension-dialog-card')];
      const [ordinaryCard] = cards();
      await Promise.all(cards().map(element => element.updateComplete));
      const countdown = element => element.shadowRoot.querySelector('.auto-dismiss');
      const onlyOrdinary = () => cards().length === 1 && cards()[0] === ordinaryCard && countdown(ordinaryCard);
      if (!onlyOrdinary()) throw Error('A submitted input must never mount a dismissal card, even before its result');
      const summary = ids => ({ role: 'assistant',
        parts: [{ type: 'text', codeflareQuestionnaire: true, codeflareDialogIds: ids, text: 'Questionnaire answer fixture' }] });
      view.messages = [summary(['different-token'])];
      await view.updateComplete;
      if (!onlyOrdinary()) throw Error('Unrelated activity must not revive the submitted input or retire an ordinary card');
      view.messages = [summary([token])];
      await view.updateComplete;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      if (!onlyOrdinary()) throw Error('A delayed result must leave only the ordinary dismissal control');
      window.matchMedia = query => query === '(prefers-reduced-motion: reduce)' ? { matches: true } : originalMatchMedia.call(window, query);
      view.closedDialogs = [ordinary, answered('reduced', token)];
      await view.updateComplete;
      await Promise.all(cards().map(element => element.updateComplete));
      await view.updateComplete;
      if (!onlyOrdinary()) throw Error('Reduced motion must also skip the submitted input card');
      window.matchMedia = originalMatchMedia;
      const unmatched = answered('unmatched-expiry', 'different-token');
      view.closedDialogs = [ordinary, unmatched, answered('keep-visible')];
      await view.updateComplete;
      const closed = cards();
      await Promise.all(closed.map(element => element.updateComplete));
      if (closed.length !== 2 || closed[0] !== ordinaryCard || closed[1].outcome.dialog.dialogId !== 'keep-visible' || !closed.every(countdown)) {
        throw Error('Only ordinary dialogs may start the dismissal countdown, including when a result never arrives');
      }
      const [, retained] = closed;
      countdown(retained).querySelector('button').click();
      await retained.updateComplete;
      if (countdown(retained)) throw Error('Keep visible must cancel the stock countdown');
      const deadline = performance.now() + 13_000;
      while (ordinaryCard.isConnected && performance.now() < deadline) {
        if (ordinaryCard.getAnimations().length) throw Error('Stock expiry must not start a collapse animation');
        await new Promise(requestAnimationFrame);
      }
      if (ordinaryCard.isConnected) throw Error('Stock expiry must remove the ordinary answer');
      if (!retained.isConnected) throw Error('Keep visible must retain the answer after stock expiry');
      const choices = ['1. A name', '2. Type something.'];
      for (const [index, answer] of choices.entries()) {
        const dialog = { dialogId: 'immediate-choice-' + index, kind: 'select', title: 'Choose a name.', options: choices, codeflareQuestionId: token };
        view.closedDialogs = [{ dialog, reason: 'answered', answer }];
        view.pendingDialogs = index ? [{ ...dialog, dialogId: 'custom-input', kind: 'input', title }] : [];
        await view.updateComplete;
        if (cards().length !== index || cards().some(element => !element.classList.contains('open-dialog-card'))) {
          throw Error('An answered choice must not render a closed card while waiting for the transcript or custom input');
        }
        await new Promise(requestAnimationFrame);
        if (view.closedDialogs.length) throw Error('Hidden choices must retire through the dialog dismissal callback');
      }
    } finally {
      window.matchMedia = originalMatchMedia;
      view.remove();
      history.replaceState(null, '', url);
    }
  }
  checkpoint('questionnaire dismissal');
  await verifyQuestionnaireDismissal();
}
try {
  await verifyRows();
  result = ${qualifying} ? JSON.stringify(checks) : 'pass';
} catch (error) {
  result = 'fail: ' + scenario + ': ' + String(error).slice(0, 500);
}
await fetch('/fixture-result', { method: 'POST', body: result });
</script></body>`;

// Parse interpolated browser code before starting Chromium so syntax failures do not time out.
const fixtureModule = fixture.split('<script type="module">')[1].split('</script>')[0];
new Script('(async () => {\n' + fixtureModule + '\n})', { filename: 'stock-system-rows.fixture.js' });

// REQ-AGENT-274: boot the actual pinned app and load the production browser
// plugin through its manifest. Only the gateway data is a fixture; this does
// not claim a writer was transferred (the packaged Host smoke covers that).
const generation = 17;
const attachment = '/api/pi-web/browserfixture/g/17/a/f3bbca20-f953-4113-b03d-3aa71a866b40/';
const previewPath = `${attachment}api/machines/local/projects/fixture-project/workspaces/fixture-workspace/file/preview`;
const previewUrl = `${previewPath}?path=launch-rail.png`;
const previewBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAYAAAAECAIAAAAiZtkUAAAAFElEQVQI12PUnn6OARUwMWAA4oQAdHkBmPR/CGcAAAAASUVORK5CYII=', 'base64');
const previewDestinations = [];
const cwd = '/home/user/workspace';
const [bound, savedPointer, savedKeyboard] = [
  'a0000000-0000-4000-8000-000000000001',
  'a0000000-0000-4000-8000-000000000002',
  'a0000000-0000-4000-8000-000000000003',
];
const created = '2026-11-01T00:00:00.000Z';
const ids = [bound, savedPointer, savedKeyboard];
const gatewayModels = [
  { provider: 'codeflare-gateway', id: 'cf-native-0001', name: 'Native Route - Approved native model' },
  { provider: 'codeflare-gateway', id: 'dynamic-0002', name: 'Dynamic Route - Approved dynamic route' },
];
let snapshotFailures = [];
let snapshotReads = [];
let recoveryThinkingFixture = false;
let streamingFixture = false;
let reviewTriageFixture = false;
let reviewTriageSaved = false;
let reportSnapshots = 0;
let allowTriageJoin;
let privateHistoryFixture = false;
let earlierPage;
const privateRequest = { requestId: '00000000-0000-4000-8000-000000000323', sessionId: bound,
  destination: `${cwd}/private-browser-fixture.txt`, purpose: 'Private browser fixture', status: 'waiting' };
const changedPrivateDestination = `${cwd}/private-browser-updated.txt`;
let privateStatusDestination = privateRequest.destination;
let privateStillActive = false;
const privateBackend = 'api/paired-plugin-backends/private-input/projects/fixture-project/workspaces/fixture-workspace';
const privateOperations = [];
let savedPrivateInput = false;
let notifiedPrivateInput = false;
const privateFixtureValue = 'synthetic-browser-only';
const previousHistory = { role: 'user', entryId: 'bounded-earlier', content: [{ type: 'text', text: 'Earlier bounded page' }] };
const privateTail = [
  // Enough one-line exchanges to scroll before manually paging.
  ...Array.from({ length: 24 }, (_, i) => ({
    role: i % 2 ? 'assistant' : 'user', entryId: `bounded-row-${i}`,
    content: [{ type: 'text', text: `History row ${i}` }],
  })),
  { role: 'user', entryId: 'bounded-tail', content: [{ type: 'text', text: 'Latest bounded page' }] },
  { role: 'assistant', entryId: 'private-test-request', content: [
    { type: 'toolCall', id: 'private-test-call', name: 'request_private_input', arguments: { destination: privateRequest.destination, purpose: privateRequest.purpose } }] },
  { role: 'toolResult', entryId: 'private-test-result', toolName: 'request_private_input', toolCallId: 'private-test-call',
    isError: false, content: [{ type: 'text', text: 'Private input requested' }], details: { privateInput: privateRequest } },
].map(message => ({ ...message, timestamp: Date.parse(created) }));
const catchUpMarker = 'Bounded tail caught up';
const privateCatchUpMessage = { role: 'user', entryId: 'bounded-catch-up', timestamp: Date.parse(created),
  content: [{ type: 'text', text: catchUpMarker }] };
let privateSocketJoined = false;
let savedLiveRows = [];
const acknowledgedPrivateOutcome = { role: 'custom', customType: 'private-input.outcome', entryId: 'private-test-outcome',
  display: true, content: 'Private input outcome acknowledged', details: { requestId: privateRequest.requestId, status: 'saved' } };
// Catch-up appends a row without moving the overlapping snapshot entries.
const currentPrivateTail = () => [...privateTail,
  ...(notifiedPrivateInput ? [acknowledgedPrivateOutcome] : []),
  ...(privateSocketJoined ? [privateCatchUpMessage] : []), ...savedLiveRows];
const { WebSocketServer } = stockRequire('ws');
const triageSockets = new WebSocketServer({ noServer: true });
const triageReport = { role: 'custom', customType: 'pr-boundary-triage-report', entryId: 'triage-report',
  content: '## PR boundary — joint triage\n\n| FINDING | VALIDITY | PROPOSED FIX | PROPORTIONALITY | MINIMAL DECISION |\n|---|---|---|---|---|\n| Stop diagnostics | Confirmed | Add request ID \\| stage | Narrow | fix: Diagnose admission |' };
const { historyMessagesFromEntries } = await import(new URL('../server/sessions/transcriptMessages.js', client));
const directDialogId = '10000000-0000-4000-8000-000000000001';
const nestedDialogId = '10000000-0000-4000-8000-000000000002';
const directQuestionnaire = { role: 'toolResult', toolName: 'ask_user_question', toolCallId: 'questionnaire-call',
  isError: false, timestamp: Date.parse(created), content: [{ type: 'text', text: 'Raw questionnaire tool output' }],
  details: { cancelled: false, codeflareDialogIds: [directDialogId], answers: [
    { question: '    Choose a color?', kind: 'option', answer: 'Blue', automatic: true },
    { question: 'Choose any extras?', kind: 'multi', answer: null, selected: [] },
  ] } };
const nestedQuestionnaire = { cancelled: false, codeflareDialogIds: [nestedDialogId], answers: [
  { question: '    What should we call it?', kind: 'custom', answer: 'Actual custom answer' },
  { question: 'Choose any tags?', kind: 'multi', answer: null, selected: [] },
] };
let questionnaireHistory = async () => [];
async function savedQuestionnaireFixture(directory) {
  const { SessionManager } = await import(new URL('../../preseed/agents/pi/node_modules/@earendil-works/pi-coding-agent/dist/index.js', import.meta.url));
  const path = join(directory, 'questionnaire.jsonl');
  // Use native transcript entries, then reopen with the public SDK before
  // sending either saved history or the nested live entry through Pi Web's projector.
  const header = { type: 'session', version: 3, id: bound, timestamp: created, cwd };
  const values = [
    { type: 'message', message: directQuestionnaire },
    { type: 'custom', customType: 'codeflare-questionnaire-result', data: nestedQuestionnaire },
    { type: 'message', message: { ...directQuestionnaire, toolCallId: 'cancelled-questionnaire',
      details: { cancelled: true, answers: [{ question: 'Cancelled fixture?', kind: 'custom', answer: 'Unsubmitted draft' }] } } },
  ];
  await writeFile(path, [header, ...values.map((entry, index) => ({ id: `row${index}`, parentId: index ? `row${index - 1}` : null,
    timestamp: created, ...entry }))].map(value => JSON.stringify(value)).join('\n') + '\n');
  return async () => {
    const branch = SessionManager.open(path).getBranch();
    const previous = process.env.CODEFLARE_PI_WEB_DAEMON;
    try {
      process.env.CODEFLARE_PI_WEB_DAEMON = '1';
      return historyMessagesFromEntries(branch);
    } finally {
      if (previous === undefined) delete process.env.CODEFLARE_PI_WEB_DAEMON;
      else process.env.CODEFLARE_PI_WEB_DAEMON = previous;
    }
  };
}
const stopRequests = [];
const questionnaireFixtureStatus = () => ({ sessionId: bound, persisted: true, isStreaming: false, isCompacting: false,
  isBashRunning: false, pendingMessageCount: 0, tokens: { input: 100, output: 30, cacheRead: 0, cacheWrite: 0, total: 130 },
  cost: 0, pendingDialogs: [] });
let questionnaireHttpCancel;
let questionnaireAnswerRequests = 0;
const questionnaireAnswers = [];
const modelWrites = [];
const workflowCommands = [];
let rejectWorkflowCommand = false;
const projectsPath = 'api/machines/local/projects';
const workspacesPath = `${projectsPath}/fixture-project/workspaces`;
const sessionsPath = 'api/machines/local/sessions';
const discoveryPaths = ['api/machines', projectsPath, workspacesPath, sessionsPath];
const gateway = new Map(Object.entries({
  'api/config': { config: {}, effectiveConfig: {}, configSources: {}, enforcedSettings: {} },
  'api/machines': { machines: [{ id: 'local', name: 'Codeflare', kind: 'local', status: 'online', createdAt: created, updatedAt: created }] },
  'api/machines/local/health': { machineId: 'local', ok: true, status: 'online', checkedAt: created },
  'api/machines/local/navigation/projects': { ids: ['fixture-project'], revision: 0 },
  'api/machines/local/navigation/projects/fixture-project/workspaces': { ids: ['fixture-workspace'], revision: 0 },
  'api/machines/local/navigation/projects/fixture-project/workspaces/fixture-workspace/session-pins': { ids: [], revision: 0 },
  'api/machines/local/sessions/unread': { catalogId: bound, catalogRevision: 0, sessions: [] },
  [projectsPath]: [{ id: 'fixture-project', name: 'Fixture', path: cwd, createdAt: created }],
  [workspacesPath]: {
    status: 'folder', projectId: 'fixture-project', diagnostics: [],
    workspaces: [{ id: 'fixture-workspace', projectId: 'fixture-project', label: 'Fixture', path: cwd, isMain: true, effectiveConfig: {} }],
  },
  'api/machines/local/sessions': ids.map((id, index) => ({
    id, cwd, path: `/fixture/pi/${id}.jsonl`, name: `Fixture conversation ${index + 1}`,
    created, modified: created, persisted: true, messageCount: 0, firstMessage: '',
  })),
  'pi-web-plugins/manifest.json': {
    lifecycleVersion: 2, terminalMode: 'required',
    plugins: [
      { id: 'pi-web.terminal', module: './pi-web.terminal/fixture.js', machineSpecific: true,
        scope: 'bundled', source: 'bundled', backendRevision: 'fixture-terminal', pairedRequestVersion: 1, pairedChannelVersion: 1 },
      { id: 'codeflare-chrome', module: './codeflare-chrome/fixture.js', machineSpecific: false },
      { id: 'files', module: './files-fixture.js', machineSpecific: false },
      { id: 'code-highlight', module: './code-highlight/pi-web-plugin.js', machineSpecific: false },
      { id: 'private-input', module: './private-input/pi-web-plugin.js', scope: 'user', source: 'user', machineSpecific: true,
        backendRevision: 'fixture-private-input', pairedRequestVersion: 1 },
    ],
  },
}));
// Observe the public selection state from the real plugin context. The wrapper
// neither supplies a fake selection nor invokes any stock control handler.
const pluginFixture = `import plugin from './index.js';
export default { ...plugin, activate(context) {
  const activated = plugin.activate(context);
  window.fixtureSelection = context.selection;
  return activated;
} };`;
const mime = { '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.ttf': 'font/ttf' };
const fontPaths = new Set((await readdir(new URL('../../web-ui/public/fonts/', import.meta.url)))
  .filter(name => name === 'mono.css' || /\.(ttf|woff2)$/.test(name)).map(name => '/fonts/' + name));

// Bundle the real frontend with the locked UI toolchain before the browser watchdog starts.
async function dashboardAssets() {
  const ui = new URL('../../web-ui/', import.meta.url);
  const { build } = await import(resolveImport('vite', new URL('package.json', ui).href));
  const base = '/analytics-fixture/';
  const { output } = await build({
    root: fileURLToPath(ui), base, logLevel: 'warn',
    // The test entry lives outside web-ui, but uses its existing DOM queries.
    resolve: { dedupe: ['@solidjs/testing-library'] },
    build: { write: false, rolldownOptions: { input: {
      analytics: fileURLToPath(new URL('./smoke-pi-web-analytics.mjs', import.meta.url)),
      operators: fileURLToPath(new URL('./smoke-pi-web-operators.mjs', import.meta.url)),
    } } },
  });
  const files = new Map(output.map(file => [base + file.fileName, file.type === 'chunk' ? file.code : file.source]));
  for (const [name, path] of [['analytics', '/admin/analytics'], ['operators', '/operators']]) {
    const entry = output.find(file => file.type === 'chunk' && file.isEntry && file.name === name);
    assert.ok(entry, `${name} browser test entry`);
    files.set(path, `<!doctype html><html lang="en"><meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <meta http-equiv="Content-Security-Policy" content="default-src 'self'; connect-src 'none'; style-src 'self' 'unsafe-inline'">
      <link rel="stylesheet" href="/fonts/mono.css"><div id="root"></div>
      <script type="module" src="${base}${entry.fileName}"></script></html>`);
  }
  return files;
}
const dashboardFiles = qualifying ? new Map() : await dashboardAssets();

let reportResult;
const browserResult = new Promise(resolve => { reportResult = resolve; });
const dismissalStarted = Promise.withResolvers();
const fixtureStartup = { documentRequests: 0, moduleRequests: 0, resultReported: false };
let servedModules = 0;
let unchangedIntent = false;
let startupDiscovery;
let loaderImage;
const server = createServer(async (req, res) => {
  if (req.method === 'POST' && req.url.startsWith('/fixture-step/')) {
    req.resume();
    progress.step = req.url.slice('/fixture-step/'.length, 100);
    res.writeHead(204).end();
    return;
  }
  if (req.method === 'POST' && req.url === '/fixture-dismissal') {
    req.resume();
    dismissalStarted.resolve();
    res.writeHead(204).end();
    return;
  }
  if (req.method === 'POST' && req.url === '/fixture-result') {
    fixtureStartup.resultReported = true;
    const chunks = [];
    let size = 0;
    try {
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 2048) { res.writeHead(413).end(); return; }
        chunks.push(chunk);
      }
      res.writeHead(204).end();
      reportResult(Buffer.concat(chunks).toString('utf8'));
    } catch { res.destroy(); }
    return;
  }
  if (req.url === '/') {
    fixtureStartup.documentRequests++;
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(fixture);
    return;
  }
  const { pathname, searchParams } = new URL(req.url, 'http://fixture');
  if (req.method === 'GET' && dashboardFiles.has(pathname)) {
    const type = pathname === '/admin/analytics' || pathname === '/operators' ? 'text/html; charset=utf-8' : mime[extname(pathname)];
    res.writeHead(200, { 'content-type': type ?? 'application/octet-stream' }).end(dashboardFiles.get(pathname));
    return;
  }
  const prefix = pathname.startsWith(attachment) ? attachment : undefined;
  const scoped = prefix ? pathname.slice(prefix.length) : undefined;
  if (fontPaths.has(pathname)) {
    const bytes = await readFile(new URL('../../web-ui/public' + pathname, import.meta.url));
    res.writeHead(200, { 'content-type': mime[extname(pathname)] }).end(bytes);
    return;
  }
  if (req.method === 'GET' && pathname === previewPath && searchParams.get('path') === 'launch-rail.png') {
    const destination = req.headers['sec-fetch-dest'];
    previewDestinations.push(destination);
    // Exercise the product outcome from the report: raw navigation is not a
    // usable image handoff. The authenticated image subresource still works.
    if (destination !== 'image' || req.headers['sec-fetch-site'] !== 'same-origin') {
      res.writeHead(403, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'Preview requires an image request in this fixture' }));
      return;
    }
    res.writeHead(200, { 'content-type': 'image/png', 'content-security-policy': "sandbox; default-src 'none'",
      'x-content-type-options': 'nosniff', 'cache-control': 'no-store' }).end(previewBytes);
    return;
  }
  if (req.method === 'POST' && scoped === '_intent') {
    req.resume();
    res.writeHead(unchangedIntent ? 204 : 202).end();
    unchangedIntent = false;
    return;
  }
  if (req.method === 'GET' && scoped === '') {
    const html = loaderImage ? appHtml.replace('</body>', '<img src="/loader-probe.png" alt=""></body>') : appHtml;
    res.writeHead(200, { 'content-type': 'text/html' }).end(html);
    return;
  }
  if (pathname === '/loader-probe.png' && loaderImage) {
    loaderImage.requested = true;
    await loaderImage.promise;
    res.writeHead(200, { 'content-type': 'image/png' }).end(previewBytes);
    return;
  }
  if (req.method === 'GET' && gateway.has(scoped)) {
    const probe = startupDiscovery;
    if (probe && prefix === attachment && discoveryPaths.includes(scoped)) {
      const reject = probe.reject.delete(scoped);
      probe.arrivals.push(scoped === sessionsPath && searchParams.get('cwd') !== cwd ? 'wrong cwd' : scoped);
      await probe.release;
      if (reject) {
        res.writeHead(503, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'Fixture metadata unavailable' }));
        return;
      }
    }
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(gateway.get(scoped)));
    return;
  }
  const modelSuffix = /^api\/machines\/local\/sessions\/([\w-]+)\/(models(?:\/catalog)?|model|defaults|thinking-levels)$/.exec(scoped);
  if (modelSuffix && ids.includes(modelSuffix[1])) {
    const [, sessionId, kind] = modelSuffix;
    let payload = {};
    if (req.method === 'POST' && (kind === 'model' || kind === 'defaults')) {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const { provider, modelId } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      modelWrites.push({ kind, provider, modelId });
      payload = kind === 'defaults' ? { defaultProvider: provider, defaultModel: modelId } : {
        sessionId, model: gatewayModels.find(model => model.id === modelId && model.provider === provider),
        isStreaming: false, isCompacting: false, isBashRunning: false, pendingMessageCount: 0,
        tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }, cost: 0,
      };
    } else if (kind === 'models') payload = { models: gatewayModels };
    else if (kind === 'models/catalog') payload = { models: gatewayModels.map(model => ({ ...model, enabled: true })), scope: 'manual' };
    else if (kind === 'thinking-levels') payload = {
      levels: recoveryThinkingFixture && sessionId === bound ? ['off', 'low', 'high'] : ['off'],
    };
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(payload));
    return;
  }
  if (privateHistoryFixture && /\/paired-plugin-backends\/private-input(?:\/|$)/.test(pathname)) {
    const submit = scoped === `${privateBackend}/submit`;
    const notify = scoped === `${privateBackend}/notify`;
    if (prefix !== attachment || req.method !== 'POST' || (!submit && !notify && scoped !== `${privateBackend}/status`)) {
      privateOperations.push('invalid');
      req.resume();
      res.writeHead(400).end();
      return;
    }
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const { input } = body;
      const waitingResponse = submit && (input?.secret === 'synthetic-unavailable' ? 'unavailable'
        : input?.secret === 'synthetic-active' ? 'active' : undefined);
      const valid = !searchParams.size && req.headers.origin === `http://${req.headers.host}`
        && Object.keys(body).length === 5
        && body.revision === 'fixture-private-input' && body.scope === 'workspace'
        && body.projectId === 'fixture-project' && body.workspaceId === 'fixture-workspace'
        && input?.sessionId === bound && input.requestId === privateRequest.requestId
        && Object.keys(input).length === (submit ? 4 : 2)
        && (!submit || input.confirmedDestination === privateRequest.destination
          && (input.secret === privateFixtureValue || waitingResponse));
      privateOperations.push(valid ? (submit ? waitingResponse ? waitingResponse + '-submit' : 'submit' : notify ? 'notify' : 'status') : 'invalid');
      if (!valid) { res.writeHead(400).end(); return; }
      if (waitingResponse) {
        privateStillActive = waitingResponse === 'active';
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ record: privateRequest, [waitingResponse]: true }));
      } else if (submit) {
        savedPrivateInput = true;
        // Model the Host losing the upstream acknowledgement after commitment.
        // A complete 503 leaves browser transport retries out of this fixture.
        res.writeHead(503, { 'content-type': 'application/json' })
          .end(JSON.stringify({ error: 'Chat service unavailable' }));
      } else {
        if (notify) notifiedPrivateInput = savedPrivateInput;
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
          record: { ...privateRequest, destination: privateStatusDestination, status: savedPrivateInput ? 'saved' : 'waiting' },
          active: privateStillActive, ...(notify && { delivered: notifiedPrivateInput }),
        }));
        privateStillActive = false;
      }
    } catch { privateOperations.push('invalid'); res.writeHead(400).end(); }
    return;
  }
  if (privateHistoryFixture && prefix === attachment && req.method === 'GET'
    && scoped === `api/machines/local/sessions/${bound}/messages` && searchParams.get('before') === '1') {
    const pending = earlierPage;
    if (pending) { pending.requests++; pending.limit = searchParams.get('limit'); }
    const stalled = await pending?.promise === 'stall';
    if (res.destroyed) return;
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
      messages: stalled ? [] : [{ ...previousHistory, timestamp: Date.parse(created) }], start: stalled ? 1 : 0,
      total: currentPrivateTail().length + 1,
    }));
    return;
  }
  const snapshot = /^api\/machines\/local\/sessions\/([\w-]+)\/transcript-snapshot$/.exec(scoped)?.[1];
  if (req.method === 'GET' && ids.includes(snapshot)) {
    if (prefix === attachment && snapshot === bound) {
      const failure = snapshotFailures.shift();
      snapshotReads.push({ status: failure ?? 200, at: performance.now() });
      if (failure) {
        res.writeHead(failure, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'Fixture snapshot failure' }));
        return;
      }
    }
    const status = { sessionId: snapshot, persisted: true, isStreaming: streamingFixture && prefix === attachment && snapshot === bound,
      isCompacting: false, isBashRunning: false,
      pendingMessageCount: 0, tokens: { input: 100, output: 30, cacheRead: 0, cacheWrite: 0, total: 130 }, cost: 0,
      contextUsage: { tokens: 130, percent: 5, contextWindow: 2600 },
      ...(recoveryThinkingFixture && snapshot === bound ? { model: gatewayModels[0], thinkingLevel: 'low' } : {}),
    };
    res.writeHead(200, { 'content-type': 'application/json' });
    res.flushHeaders();
    if (snapshot === bound) await delay(100);
    const messages = reviewTriageFixture && snapshot === bound && prefix === attachment ? [
      { role: 'user', entryId: 'questionnaire-prompt', content: [{ type: 'text', text: 'Ask me a questionnaire' }] },
      { role: 'custom', customType: 'pr-boundary-triage-correction', entryId: 'triage-reminder', display: false, content: 'Review is ready for triage. Call `submit_review_triage`.' },
      { role: 'custom', customType: 'pr-boundary-triage-correction', entryId: 'triage-correction', content: 'Previous triage report superseded fixture' },
      { role: 'custom', customType: 'codeflare:validator-state', entryId: 'validator-paused', display: false, content: 'Validator paused.' },
      { role: 'custom', customType: 'codeflare:validator-state', entryId: 'validator-resumed', display: false, content: 'Validator resumed.' },
      { role: 'custom', customType: 'pr-boundary-fix-follow-up', entryId: 'triage-fix', display: false, content: 'Internal FIX handoff fixture' },
      { role: 'custom', customType: 'unrelated-diagnostic', entryId: 'other-diagnostic', content: 'Unrelated system fixture' },
      // The same committed live row is returned at the saved tail after reconnect.
      ...(reviewTriageSaved ? [triageReport, ...await questionnaireHistory()] : []),
    ] : [];
    const includesReport = messages.includes(triageReport);
    if (includesReport) reportSnapshots++;
    const tail = currentPrivateTail();
    const page = privateHistoryFixture && snapshot === bound && prefix === attachment ?
      { messages: tail, start: 1, total: tail.length + 1 } : { messages, start: 0, total: messages.length };
    res.end(JSON.stringify({ page, status, seq: includesReport ? 9 : savedLiveRows.length ? 5 : 0, partial: null }));
    return;
  }
  if (reviewTriageFixture && prefix === attachment && req.method === 'POST'
      && scoped === `api/machines/local/sessions/${bound}/dialogs/cancel`) {
    const fixture = questionnaireHttpCancel;
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      assert.ok(fixture);
      fixture.requests++;
      assert.deepEqual(body, { cwd, dialogId: fixture.dialog.dialogId });
      await fixture.confirmation.promise;
      const receipt = await fixture.cancel();
      assert.equal(receipt.result, 'closed');
      assert.equal(receipt.outcome.codeflareBrowserCancelled, true);
      assert.equal(receipt.outcome.answer, undefined);
      // Do not forward the service's close event: exercise only the HTTP receipt.
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(receipt));
    } catch (error) {
      if (fixture) fixture.error = String(error);
      res.writeHead(400).end();
    }
    return;
  }
  if (reviewTriageFixture && req.method === 'POST' && scoped === `api/machines/local/sessions/${bound}/dialogs/answer`) {
    questionnaireAnswerRequests++;
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const { dialogId, value } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const reply = questionnaireStore.answer(questionnaireSession, dialogId, value);
      questionnaireAnswers.push({ dialogId, value: reply.outcome?.answer });
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ result: reply.status, outcome: reply.outcome,
        sessionStatus: questionnaireFixtureStatus(),
      }));
    } catch { res.writeHead(400).end(); }
    return;
  }
  if (req.method === 'POST' && prefix === attachment && scoped === `api/machines/local/sessions/${bound}/abort`) {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    stopRequests.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    res.writeHead(503, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'Chat service unavailable' }));
    return;
  }
  if (req.method === 'POST' && prefix === attachment && scoped === `api/machines/local/sessions/${bound}/commands/run`) {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    workflowCommands.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(rejectWorkflowCommand
      ? { type: 'unsupported', message: 'Fixture rejection' } : { type: 'done' }));
    return;
  }
  const inbox = /^api\/machines\/local\/sessions\/([\w-]+)\/notifications$/.exec(scoped)?.[1];
  if (req.method === 'GET' && ids.includes(inbox)) {
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
      daemonInstanceId: bound, catalogRevision: 0,
      summary: { sessionId: inbox, cwd, inboxRevision: 0, retainedCount: 0, discardedCount: 0 },
      notifications: [], dismissThrough: { order: 0, overflowWatermark: 0 },
    }));
    return;
  }
  if (scoped === 'pi-web-plugins/pi-web.terminal/fixture.js') {
    res.writeHead(200, { 'content-type': 'application/javascript' }).end(`import plugin from './pi-web-plugin.js';
export default { ...plugin, activate(context) {
  const terminal = plugin.activate(context);
  return { ...terminal, start(args) { terminal.start(args); window.fixtureTerminalStarted = true; } };
} };`);
    return;
  }
  if (req.method === 'POST' && scoped?.endsWith('/terminal.list-runs')) {
    req.resume();
    res.writeHead(409, { 'content-type': 'application/json' })
      .end(JSON.stringify({ error: 'Request is outside the active Chat conversation' }));
    return;
  }
  if (req.method === 'POST' && scoped?.endsWith('/terminal.list')) {
    req.resume();
    res.writeHead(200, { 'content-type': 'application/json' }).end('[]');
    return;
  }
  if (scoped === 'pi-web-plugins/codeflare-chrome/fixture.js') {
    if (loaderImage) await loaderImage.promise;
    res.writeHead(200, { 'content-type': 'text/javascript' }).end(pluginFixture);
    return;
  }
  if (scoped === 'pi-web-plugins/files-fixture.js') {
    // Supply a synthetic TOML file to the stock content renderer.
    res.writeHead(200, { 'content-type': 'text/javascript' }).end(`
      const content = { pluginId: 'pi-web', id: 'content-rendering', version: 1, parse: value => value };
      const file = { machineId: 'local', filePath: 'wrangler.toml', text: ${JSON.stringify('[build]\ncommand = "npm run build"\ntimeout = 30\n')} };
      export default { apiVersion: 5, name: 'Fixture Files', requires: [content], activate({ html }) {
        let renderer;
        return { start: ({ capabilities }) => { renderer = capabilities.resolve(content); }, contributions: {
          workspacePanels: [{ id: 'workspace.files', title: 'Files', render: () => html\`
            <div data-fixture-files>\${renderer.renderText({ ...file, controls: 'external', rendererId: 'code-highlight:highlighted' })}</div>
          \` }],
        } };
      } };
    `);
    return;
  }
  const assetPath = scoped ?? pathname.slice(1);
  if (assetPath === 'pi-web-plugins/codeflare-chrome/index.js') {
    res.writeHead(200, { 'content-type': 'text/javascript' }).end(chromeBundle.outputFiles[0].contents);
    return;
  }
  const pluginAsset = /^pi-web-plugins\/codeflare-chrome\/(footer\.css)$/.exec(assetPath)?.[1];
  const name = /^assets\/([\w.-]+)$/.exec(assetPath)?.[1];
  const stockPlugin = /^pi-web-plugins\/(code-highlight|files|pi-web\.terminal)\/pi-web-plugin\.js$/.exec(assetPath)?.[1];
  const file = assetPath === 'pi-web-plugins/private-input/pi-web-plugin.js'
    ? new URL('../pi-packages/private-input/browser/pi-web-plugin.js', client)
    : stockPlugin
    ? new URL('../pi-web-plugins/' + (stockPlugin === 'pi-web.terminal' ? 'terminal' : stockPlugin) + '/browser/pi-web-plugin.js', client)
    : pluginAsset ? new URL(pluginAsset, chromePlugin)
      : name && assets.includes(name) ? new URL(assetPath, client) : browserModules.get(assetPath);
  if (req.method === 'GET' && file) {
    fixtureStartup.moduleRequests++;
    try {
      const bytes = await readFile(file);
      servedModules++;
      res.writeHead(200, { 'content-type': mime[extname(file.pathname)] ?? 'application/octet-stream' }).end(bytes);
      return;
    } catch { res.writeHead(500).end(); return; }
  }
  res.writeHead(404).end();
});
// Chromium's private DevTools pipe shares the existing CI browser process and
// does not expose a debug port. Input.dispatch* produces trusted DOM events.
function connectDevTools(child, onEvent, progress) {
  const [input, output] = child.stdio.slice(3);
  const pending = new Map();
  progress.pendingMethods = () => [...pending.values()].map(({ method }) => method);
  let sequence = 0;
  let buffered = '';
  output.setEncoding('utf8');
  output.on('data', chunk => {
    const messages = (buffered + chunk).split('\0');
    buffered = messages.pop();
    for (const message of messages) {
      const reply = JSON.parse(message);
      if (reply.method) { onEvent(reply); continue; }
      const pair = pending.get(reply.id);
      if (!pair) continue;
      pending.delete(reply.id);
      if (reply.error) pair.reject(Error(reply.error.message));
      else pair.resolve(reply.result);
    }
  });
  return (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = ++sequence;
    pending.set(id, { method, resolve, reject });
    input.write(JSON.stringify({ id, method, params, sessionId }) + '\0', error => {
      if (!error) return;
      pending.delete(id);
      reject(error);
    });
  });
}

// REQ-SETUP-034: run in the real app frame and the embedded Chat document.
function verifyFixedWidthCode(prose, ...samples) {
  const doc = prose.ownerDocument;
  const style = node => doc.defaultView.getComputedStyle(node);
  const type = node => [style(node).fontFamily, style(node).fontSize];
  const [family, size] = type(prose);
  const original = samples.map(type);
  doc.documentElement.dataset.brandFont = 'system';
  try {
    const [branded, currentSize] = type(prose);
    if (branded === family || !branded.includes('system-ui') || currentSize !== size) {
      throw Error('Proportional branding must change only the interface family');
    }
    samples.forEach((node, index) => {
      const [mono, pixels] = original[index];
      const [current, currentPixels] = type(node);
      if (!node.checkVisibility() || !mono.includes('JetBrains Mono') || current !== mono || currentPixels !== pixels) {
        throw Error(node.tagName + ' must retain its fixed-width family and size: ' + original[index] + ' -> ' + type(node));
      }
    });
  } finally { delete doc.documentElement.dataset.brandFont; }
}

// REQ-SUB-029/031/038/039: exercise the routed Solid page, not a copy of its DOM.
async function verifyAnalyticsLayout(page, send) {
  const frame = `document.getElementById('analytics-check')`;
  try {
    for (const [width, textScale = 100, zoom = 100] of [
      [1440], [1024], [899], [820], [768], [375], [375, 125], [1440, 100, 125],
    ]) {
      const touch = width <= 1024;
      const label = `Analytics ${width}px at ${textScale}% text, ${zoom}% CSS zoom`;
      try {
        await send('Emulation.setTouchEmulationEnabled', { enabled: touch });
        await page(`(async () => {
          const viewport = document.createElement('iframe');
          viewport.id = 'analytics-check';
          viewport.style.cssText = 'position:fixed;inset:0;border:0;width:${width}px;height:844px;z-index:2147483647';
          viewport.src = '/admin/analytics';
          await new Promise(resolve => { viewport.onload = resolve; document.body.append(viewport); });
          await viewport.contentWindow.analytics.prepare(${width}, ${textScale}, ${touch}, ${zoom});
        })()`);
        for (const type of ['rawKeyDown', 'keyUp']) {
          await send('Input.dispatchKeyEvent', { type, key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
        }
        const directory = process.env.CI_ANALYTICS_SCREENSHOTS;
        if (directory) {
          await mkdir(directory, { recursive: true });
          const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true,
            clip: { x: 0, y: 0, width, height: 844, scale: 1 } });
          await writeFile(join(directory, `${width}-${textScale}-${zoom}.png`), Buffer.from(data, 'base64'));
        }
        await page(`${frame}.contentWindow.analytics.verify()`);
        // Unlike the isolated Dashboard fixture, this frame loads the production index.css reset.
        if (width === 1024) await page(`(() => {
          const doc = ${frame}.contentDocument;
          const shell = doc.querySelector('.admin-shell');
          const pre = shell.appendChild(doc.createElement('pre'));
          const code = shell.appendChild(doc.createElement('code'));
          pre.textContent = 'const width = 42;';
          code.textContent = 'width';
          (${verifyFixedWidthCode.toString()})(shell, pre, code);
        })()`);
        console.log(`${label} passed: ${touch ? '44px touch targets, ' : ''}keyboard focus, month grid, UTC bounds, saved rate and aligned user rows`);
      } catch (error) {
        throw Error(`${label}: ${error.message}`, { cause: error });
      } finally {
        await page(`${frame}?.remove()`);
      }
    }
  } finally {
    await send('Emulation.setTouchEmulationEnabled', { enabled: false });
  }
}

async function verifyOperatorLayouts(page, send) {
  const frame = `document.getElementById('operator-check')`;
  const directory = process.env.CI_PI_WEB_COMPOSER_SCREENSHOTS;
  if (directory) await mkdir(join(directory, 'operators'), { recursive: true });
  for (const [width, height] of [[1024, 940], [390, 844], [320, 540]]) {
    let step = 'mount';
    try {
      await send('Emulation.setTouchEmulationEnabled', { enabled: width <= 640 });
      await page(`(async () => {
        const viewport = document.createElement('iframe');
        viewport.id = 'operator-check';
        viewport.style.cssText = 'position:fixed;inset:0;border:0;width:${width}px;height:${height}px;z-index:2147483647';
        viewport.src = '/operators';
        await new Promise(resolve => { viewport.onload = resolve; document.body.append(viewport); });
        viewport.contentWindow.focus();
      })()`);
      for (step of ['runs', 'catalog-error', 'catalog', 'access', 'configure', 'installed', 'create', 'import', 'tested', 'submit', 'result', 'diagnostics', 'review', 'audience']) {
        const key = step === 'catalog-error' ? 'ArrowRight' : step === 'review' ? 'Escape' : null;
        if (key) for (const type of ['rawKeyDown', 'keyUp']) {
          await send('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode: key === 'Escape' ? 27 : 39 });
        }
        await page(`${frame}.contentWindow.operators('${step}')`);
        if (directory && width > 320) {
          const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true,
            clip: { x: 0, y: 0, width, height, scale: 1 } });
          await writeFile(join(directory, 'operators', `${width}-${step}.png`), Buffer.from(data, 'base64'));
        }
      }
      console.log(`Operators ${width}×${height}: Catalog, activation, private copies, Runs, review and audience passed`);
    } catch (error) {
      throw Error(`Operators ${width}×${height} ${step}: ${error.message}`, { cause: error });
    } finally {
      await page(`${frame}?.remove()`);
      await send('Emulation.setTouchEmulationEnabled', { enabled: false });
    }
  }
}

// Exercise Pi's actual SGR backgrounds through the pinned xterm DOM renderer.
async function verifyClassicTheme(page) {
  const { classicTheme } = await import('../../image/pi-classic-theme.mjs');
  const modules = fileURLToPath(new URL('../../preseed/agents/pi/node_modules/', import.meta.url));
  const config = await classicTheme(modules);
  const { loadThemeFromPath, setThemeInstance } = await import(join(modules, '@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js'));
  const dir = await mkdtemp(join(tmpdir(), 'classic-theme-'));
  try {
    const path = join(dir, 'Codeflare.json');
    await writeFile(path, JSON.stringify(config));
    const theme = loadThemeFromPath(path, 'truecolor');
    setThemeInstance(theme);
    const { UserMessageComponent } = await import(join(modules, '@earendil-works/pi-coding-agent/dist/modes/interactive/components/user-message.js'));
    const text = new UserMessageComponent('U', undefined, 0).render(10).find(line => line.includes('U'))
      + ['toolPendingBg', 'toolSuccessBg', 'toolErrorBg'].map((role, i) => theme.bg(role, String(i + 1))).join('')
      + '\x1b[48;2;12;34;56m4\x1b[49m';
    const web = createRequire(new URL('../../web-ui/package.json', import.meta.url));
    const bundle = await build({ entryPoints: [web.resolve('@xterm/xterm')], bundle: true, format: 'iife', globalName: 'xt', write: false });
    const styles = await readFile(new URL('../../web-ui/src/styles/terminal.css', import.meta.url), 'utf8');
    const binding = await transform(await readFile(new URL('../../web-ui/src/lib/terminal-theme.ts', import.meta.url), 'utf8'),
      { loader: 'ts', format: 'iife', globalName: 'classic' });
    await page(`(async () => {
      ${bundle.outputFiles[0].text}
      ${binding.code}
      const host = document.createElement('div');
      const style = document.createElement('style');
      style.textContent = ${JSON.stringify(styles)};
      host.className = 'terminal-container--pi';
      host.style.cssText = 'position:fixed;left:0;top:0;width:500px;height:80px;--accent-hsl:120,100%,50%';
      document.body.append(host, style);
      const term = new xt.Terminal({cols: 20, rows: 2, allowProposedApi: true, allowTransparency: true, theme: {background:'#00000000'}});
      try {
        term.open(host);
        classic.attachClassicTheme(term.parser, host);
        const select = flag => new Promise(resolve => term.write('\\x1b]6973;' + flag + '\\x07', resolve));
        await select(1);
        await new Promise(resolve => term.write(${JSON.stringify(text)}, resolve));
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const cells = [...host.querySelectorAll('.xterm-rows span')];
        const fill = i => getComputedStyle(cells.find(cell => cell.textContent.trim() === (i === 0 ? 'U' : String(i)))).backgroundColor;
        if (fill(0) !== 'rgba(0, 255, 0, 0.7)' || fill(4) !== 'rgb(12, 34, 56)') throw Error('Wrong Classic user or unrelated background');
        if (fill(1) !== 'rgba(40, 44, 50, 0.7)' || fill(2) !== 'rgba(25, 50, 31, 0.7)' || fill(3) !== 'rgba(65, 34, 31, 0.7)') {
          throw Error('Wrong Classic tool backgrounds: ' + [1,2,3].map(fill));
        }
        host.style.setProperty('--accent-hsl', '0,100%,50%');
        if (fill(0) !== 'rgba(255, 0, 0, 0.7)') throw Error('Classic did not follow accent');
        await select(0);
        if (fill(0) !== 'rgb(1, 74, 101)') throw Error('Overrode personal theme with identical RGB');
        host.className = '';
        await select(1);
        if (!fill(0).startsWith('rgb(')) throw Error('Classic style leaked into another terminal');
      } finally { term.dispose(); host.remove(); style.remove(); }
    })()`);
  } finally { await rm(dir, { recursive: true, force: true }); }
}

async function verifyStockTranscriptControls(child, origin, progress, runSeparately) {
  const requests = [];
  const sessionWrites = [];
  const startupRequests = new Map();
  const startupEvents = [];
  const triageFrames = [];
  const workflowImageUrl = 'https://example.invalid/image.png';
  let workflowImageRequests = 0;
  const cdp = connectDevTools(child, ({ method, params }) => {
    if (method === 'Network.requestWillBeSent') {
      const { requestId, request: { method, url, postData, headers } } = params;
      if (url === workflowImageUrl) workflowImageRequests++;
      const { pathname } = new URL(url);
      if (pathname.startsWith(attachment) && /\/(?:machines|projects|workspaces|sessions|transcript-snapshot|notifications|unread|terminal\.list(?:-runs)?)$/.test(pathname)) {
        startupRequests.set(requestId, pathname);
        startupEvents.push({ pathname, requested: true, initiator: pathname.endsWith('/terminal.list')
          ? params.initiator.stack?.callFrames.map(frame => frame.functionName).filter(Boolean) : undefined });
      }
      if (method === 'POST' && /\/api\/machines\/local\/sessions\/[\w-]+\/prompt$/.test(pathname)) sessionWrites.push(pathname);
      if (pathname.endsWith('/_intent') || method === 'POST' && /\/api\/(?:machines\/local\/)?sessions$/.test(pathname)) {
        const contentType = Object.entries(headers).find(([name]) => name.toLowerCase() === 'content-type')?.[1];
        requests.push({ requestId, request: { method, url, postData, contentType } });
      }
    } else if (method === 'Network.responseReceived') {
      const pathname = startupRequests.get(params.requestId);
      if (pathname) startupEvents.push({ pathname, status: params.response.status });
      const record = requests.find(({ requestId }) => requestId === params.requestId);
      if (record) record.status = params.response.status;
    } else if (method === 'Network.loadingFinished') {
      const pathname = startupRequests.get(params.requestId);
      if (pathname) startupEvents.push({ pathname, finished: true });
    } else if (method === 'Network.webSocketFrameReceived' && reviewTriageFixture && params.response.payloadData.includes(triageReport.entryId)) {
      triageFrames.push(JSON.parse(params.response.payloadData));
    }
  }, progress);
  const { targetInfos } = await cdp('Target.getTargets');
  const target = targetInfos.find(({ type, url }) => type === 'page' && url === `${origin}/`);
  assert.ok(target, 'the stock rendering fixture must have a Chromium page');
  const { sessionId } = await cdp('Target.attachToTarget', { targetId: target.targetId, flatten: true });
  const send = (method, params) => cdp(method, params, sessionId);
  await send('Page.enable');
  await send('Network.enable', { maxPostDataSize: 4096 });
  const page = async expression => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (exceptionDetails) throw Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  };
  await send('Emulation.setDeviceMetricsOverride', { width: 900, height: 360, deviceScaleFactor: 1, mobile: true });
  try {
    await send('Emulation.setTouchEmulationEnabled', { enabled: true });
    await page(`(async () => {
      const viewport = document.createElement('iframe');
      viewport.style.cssText = 'position:fixed;left:-3000px;top:0;border:0;width:900px;height:360px';
      viewport.srcdoc = ${JSON.stringify(compactCloneFixture)};
      try {
        await new Promise(resolve => {
          viewport.addEventListener('load', resolve, { once: true });
          document.body.appendChild(viewport);
        });
        if (!viewport.contentWindow.matchMedia('(pointer: coarse)').matches) throw Error('Expected a coarse-pointer tablet');
        const doc = viewport.contentDocument;
        const check = ${checkShortCloneClearance.toString()};
        check(doc, 900, 360);
        viewport.style.height = '400px';
        const workspace = doc.querySelector('.layout-workspace--chat');
        workspace.style.setProperty('--workspace-keyboard-inset', '48px');
        workspace.setAttribute('data-workspace-keyboard', 'open');
        check(doc, 900, 400, 48);
        // Expanded Chat can use the space below the same upper anchor. The stock popup remains inside the frame.
        doc.querySelector('.repository-restore-notices').remove();
        workspace.removeAttribute('data-chat-compact');
        workspace.style.removeProperty('--chat-compact-height');
        workspace.removeAttribute('data-workspace-keyboard');
        for (const width of [760, 390]) {
          viewport.style.width = width + 'px';
          const ceiling = doc.querySelector('.repository-restore-anchor--chat').getBoundingClientRect().bottom;
          const frame = doc.querySelector('.pi-web-chat__frame').getBoundingClientRect();
          if (frame.top < ceiling - 1 || frame.top > ceiling + 13 || frame.height < 270) {
            throw Error('Short Chat frame must start just below the repository-restore anchor: ' + JSON.stringify({ width, ceiling, frame }));
          }
        }
      } finally {
        viewport.remove();
      }
    })()`);
  } finally {
    await send('Emulation.setTouchEmulationEnabled', { enabled: false });
    await send('Emulation.clearDeviceMetricsOverride');
  }
  if (!qualifying) {
    await runSeparately('Analytics report layout', () => verifyAnalyticsLayout(page, send), 25_000);
    await runSeparately('Operator layouts', () => verifyOperatorLayouts(page, send), 25_000);
  }
  const until = async (label, read, accepts, timeoutMs = 6000) => {
    const expires = Date.now() + timeoutMs;
    let last;
    progress.waitingFor = label;
    progress.lastWait = label;
    try {
      do {
        try { last = await read(); }
        catch (error) {
          if (!/Execution context was destroyed|Cannot find (?:default )?(?:execution )?context/i.test(error.message)) throw error;
        }
        if (accepts(last)) return last;
        await delay(50);
      } while (Date.now() < expires);
      throw Error(`${label}: last observed ${JSON.stringify(last)}; requests=${JSON.stringify(requests)}`);
    } finally { progress.waitingFor = undefined; }
  };
  const app = id => `${origin}${attachment}?project=fixture-project&workspace=fixture-workspace&session=${id}&view=chat`;
  const list = `document.querySelector('pi-web-app')?.shadowRoot?.querySelector('app-navigation-panel')?.shadowRoot
    ?.querySelector('session-list')?.shadowRoot`;
  const plus = 'button.start-session-button:not(:disabled)';
  const row = id => `.action-row[data-session-id="${id}"][data-archived="false"][data-selecting="false"]`;
  const state = () => page(`(() => {
    const list = ${list};
    const selection = window.fixtureSelection?.getSnapshot();
    return { url: location.href, loadedAt: performance.timeOrigin, workspace: selection?.selectedWorkspace?.path,
      selected: selection?.selectedSession?.id, current: list?.querySelector('[aria-current="true"][data-session-id]')?.dataset.sessionId,
      ids: [...(list?.querySelectorAll('.action-row[data-session-id]') ?? [])].map(row => row.dataset.sessionId).sort(),
      pending: !!list?.querySelector('.pending-session-row'),
      plus: !!list?.querySelector(${JSON.stringify(plus)})?.checkVisibility({ visibilityProperty: true }) };
  })()`);
  const waitCurrent = (label, id, previousLoad) => until(label, state, value => value?.url === app(id)
    && value.loadedAt !== previousLoad && value.workspace === cwd && value.selected === id && value.current === id && value.plus);
  const navigate = async id => {
    const { errorText } = await send('Page.navigate', { url: app(id) });
    assert.equal(errorText, undefined);
    await waitCurrent('stock deep link', id);
  };
  const reload = async () => {
    const { loadedAt } = await state();
    await send('Page.reload');
    await waitCurrent('stock reload', bound, loadedAt);
  };
  const afterRender = () => page('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))');
  const verifyPassive = async label => {
    await afterRender();
    assert.deepEqual(requests, [], `${label} must not send an intent or stock creation request`);
  };

  // The wrapper seeds the Files pane closed before loading the stock frame.
  // Leave the Sessions sidebar open here for the navigation assertions below.
  await page(`localStorage.setItem('pi-web:panel-collapse:v1', JSON.stringify({
    version: 1, navigationPanelCollapsed: false, workspacePanelCollapsed: true,
  }))`);
  await navigate(savedPointer);
  await verifyPassive('deep link to another conversation');
  const savedReads = await verifyEmbeddedDiscovery('saved');
  await until('stock Terminal activation', () => page('window.fixtureTerminalStarted'), Boolean);
  await until('unread catalog and bound notification read', savedReads, events =>
    events.some(event => event.pathname.endsWith('/sessions/unread') && event.status === 200)
    && events.some(event => event.pathname.endsWith(`/${bound}/notifications`) && event.status === 200));
  const savedEvents = savedReads();
  const snapshotReady = savedEvents.findIndex(event => event.pathname.endsWith(`/${bound}/transcript-snapshot`) && event.finished);
  const firstInbox = savedEvents.findIndex(event => event.pathname.endsWith(`/${bound}/notifications`) && event.requested);
  assert.ok(snapshotReady >= 0 && snapshotReady < firstInbox, 'request the bound inbox after the transcript snapshot');
  await runSeparately('Vibe composer hint and caret checks', async () => {
    await applyFixtureGraphite(page);
    await verifyVibeComposerHint(page, send, until);
  }, 20_000);
  progress.step = 'gateway model picker and browser navigation';
  await verifyGatewayModelLabels(page, until);
  await page(`(() => {
    history.pushState(null, '', ${JSON.stringify(app(savedPointer))});
    history.pushState(null, '', ${JSON.stringify(app(bound))});
    history.back();
  })()`);
  await waitCurrent('stock Back', savedPointer);
  await verifyPassive('Back to another conversation');
  await page('history.forward()');
  await waitCurrent('stock Forward', bound);
  await verifyPassive('Forward to the bound conversation');
  await reload();
  await verifyPassive('reload');

  async function verifyDashboardHover() {
    const controlCss = await Promise.all(['button', 'onboarding-page', 'configure-step'].map(file =>
      readFile(new URL(`../../web-ui/src/styles/${file}.css`, import.meta.url), 'utf8')));
    const html = '<!doctype html><style>' + [dashboardReset, ...dashboardCss, ...workspaceCss, ...controlCss].join('\n') + '</style>'
      + '<div class="dashboard dashboard-container" style="display:block">'
      + '<button class="dashboard-new-session-btn">+ New Session</button>'
      + '<div class="dashboard-browsers" style="display:block">' + dashboardRows.file + dashboardRows.repo + '</div>'
      + '<div class="dashboard-summaries" style="display:block"><div class="stat-card"><div class="stat-card__header"><a href="#profile" class="dashboard-github-card__link">OctoCat</a></div>'
      + '<div class="stat-card__metrics">' + dashboardRows.latest + '</div></div>'
      + '<div class="stat-card"><div class="stat-card__header">Example</div><div class="stat-card__metrics"><div class="stat-card__metric">Usage</div></div></div></div>'
      + '<div class="stat-card session-stat-card" data-status="running"><button class="session-stat-card__selector">Session</button></div></div>';
    await page(`new Promise(resolve => {
      const frame = document.createElement('iframe');
      frame.id = 'hover-check';
      frame.style.cssText = 'position:fixed;inset:0;border:0;width:400px;height:340px;z-index:2147483647';
      frame.onload = () => resolve(true);
      frame.srcdoc = ${JSON.stringify(html)};
      document.body.append(frame);
    })`);
    try {
      await page(`(() => {
        const doc = document.getElementById('hover-check').contentDocument;
        const base = doc.createElement('style');
        base.textContent = ${JSON.stringify(appBaseCss)};
        const measure = () => {
          const button = doc.querySelector('.dashboard-new-session-btn');
          const style = doc.defaultView.getComputedStyle(button);
          return [parseFloat(style.fontSize), parseFloat(style.paddingInlineStart), button.getBoundingClientRect().height];
        };
        const original = measure();
        doc.head.prepend(base);
        // REQ-SETUP-037: exercise the production control styles in the 400px frame.
        const controls = doc.body.appendChild(doc.createElement('div'));
        controls.innerHTML = '<div class="onboarding-continue-btn"><button type="button" class="button" data-variant="primary" data-size="md" data-icon-position="right">'
          + '<span class="button-content">Continue to Codeflare</span><svg class="button-icon" width="16" height="16"></svg></button></div>';
        const continueButton = controls.querySelector('.onboarding-continue-btn button');
        const sizes = [['sm', 12, 6, 12, 6], ['md', 14, 8, 16, 8], ['lg', 16, 12, 24, 10]];
        for (const [size] of sizes) {
          const button = controls.appendChild(doc.createElement('button'));
          button.className = 'button';
          button.dataset.variant = 'secondary';
          button.dataset.size = size;
          button.innerHTML = '<span class="button-content">Load more</span>';
        }
        controls.insertAdjacentHTML('beforeend',
          '<div class="configure-step"><div class="email-input-row"><button class="button" data-size="sm" data-variant="secondary"><span class="button-content">Add</span></button></div></div>'
          + '<div class="settings-panel open"><div class="settings-appearance"><button class="button" data-size="sm" data-variant="ghost"><span class="button-content">Reset to admin defaults</span></button></div></div>');
        const add = controls.querySelector('.email-input-row button');
        const reset = controls.querySelector('.settings-appearance button');
        for (const control of controls.querySelectorAll('button, a')) control.style.transition = 'none';
        for (const scale of [90, 80, 100, 110, 120]) {
          if (scale !== 90) doc.documentElement.dataset.brandScale = String(scale);
          const compact = measure();
          if (compact.some((value, i) => Math.abs(value - Math.max(i === 2 ? 44 : 0, original[i] * scale / 100)) > 0.1)) {
            throw Error('Expected Codeflare type, spacing and launch height at ' + scale + '%');
          }
          if (continueButton.getBoundingClientRect().height < 44) throw Error('Continue target too short at ' + scale + '%');
          if (add.getBoundingClientRect().height < 44) throw Error('Setup Add target too short at ' + scale + '%');
          const resetStyle = doc.defaultView.getComputedStyle(reset);
          if (Math.abs(parseFloat(resetStyle.paddingBlockStart) - 7 * scale / 100) > 0.1 ||
              Math.abs(parseFloat(resetStyle.paddingInlineStart) - 12 * scale / 100) > 0.1) {
            throw Error('Incorrect Settings Reset padding at ' + scale + '%: ' + resetStyle.padding);
          }
          for (const [size, ...expected] of sizes) {
            const button = controls.querySelector(':scope > [data-size="' + size + '"]');
            const style = doc.defaultView.getComputedStyle(button);
            const actual = [style.fontSize, style.paddingBlockStart, style.paddingInlineStart, style.columnGap];
            const rect = button.getBoundingClientRect();
            if (Math.min(rect.width, rect.height) < 44 || actual.some((px, i) => Math.abs(parseFloat(px) - expected[i] * scale / 100) > 0.1)) {
              throw Error('Incorrect ' + size + ' button at ' + scale + '%: ' + actual.join(', ') + ', height ' + rect.height);
            }
          }
        }
        controls.remove();
        delete doc.documentElement.dataset.brandScale;
        base.remove();
      })()`);
      for (const selector of ['.dashboard-new-session-btn', '.storage-item-name', '.github-repo-name', '.github-repo-clone-btn',
        '.dashboard-github-card__link', '.dashboard-github-card__repo', '.dashboard-github-card__age',
        '.stat-card:last-child .stat-card__header', '.stat-card:last-child .stat-card__metric', '.session-stat-card__selector']) {
        const target = `document.getElementById('hover-check').contentDocument.querySelector(${JSON.stringify(selector)})`;
        const point = await page(`(() => {
          const cell = ${target};
          cell.scrollIntoView({block:'center', behavior:'instant'});
          const rect = cell.getBoundingClientRect();
          return {x:rect.left + rect.width / 2, y:rect.top + rect.height / 2};
        })()`);
        await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
        await until('Dashboard hover ' + selector, () => page(`(() => {
          const cell = ${target};
          const shade = 'rgba(63, 63, 70, 0.5)';
          if (!cell.matches(':hover') || getComputedStyle(cell).textDecorationLine !== 'none') return false;
          if (cell.matches('.dashboard-new-session-btn')) return true;
          const card = cell.closest('.session-stat-card');
          if (card) {
            const style = getComputedStyle(card);
            return style.backgroundImage.includes(shade) && style.backgroundColor === 'rgb(7, 91, 153)';
          }
          const row = cell.closest('.storage-item, .github-repo-row, .stat-card__metric, .stat-card__header');
          if (cell !== row && getComputedStyle(cell).backgroundColor !== 'rgba(0, 0, 0, 0)') return false;
          const tile = row.closest('.stat-card');
          if (tile) {
            const bounds = tile.getBoundingClientRect(), paint = row.getBoundingClientRect();
            if (Math.abs(paint.left - bounds.left - tile.clientLeft) > 1 || Math.abs(paint.width - tile.clientWidth) > 1) return false;
          }
          return getComputedStyle(row).backgroundColor === shade;
        })()`), Boolean);
      }
    } finally { await page(`document.getElementById('hover-check').remove()`); }
  }
  if (!qualifying) {
    await verifyClassicTheme(page);
    await verifyDashboardHover();
  }
  const activityRoot = "document.querySelector('pi-web-app').shadowRoot.querySelector('conversation-layout').shadowRoot";
  const agentBadge = () => page(`(() => {
    const badge = ${activityRoot}.querySelector('.codeflare-agents');
    return badge?.checkVisibility() ? badge.textContent : null;
  })()`);
  await page(`document.documentElement.dataset.codeflareAgents = '2 agents running · 1 queued'`);
  await until('idle composer shows background work', agentBadge, text => text === '2 agents running · 1 queued');
  await page(`window.savedActivity = ${activityRoot}.host.activity;
    ${activityRoot}.host.activity = { phase: 'active', label: 'running tool', detail: 'bash' }`);
  const sharedActivity = (label = 'bash') => page(`(() => {
    const docks = ${activityRoot}.querySelectorAll('.activity-dock');
    const foreground = docks[0]?.querySelector('.activity-text:not(.codeflare-agent-count)');
    const count = docks[0]?.querySelector('.codeflare-agent-count');
    return docks.length === 1 && foreground?.checkVisibility() && foreground.clientWidth > 0
      && foreground.textContent.includes(${JSON.stringify(label)}) && count?.checkVisibility()
      && count.clientWidth > 0 && count.clientWidth >= count.scrollWidth ? count.textContent : null;
  })()`);
  await until('one badge keeps the tool and background count visible', sharedActivity, text => text === '2 agents running · 1 queued');
  await page(`document.documentElement.dataset.codeflareAgents = '1 agent running'`);
  await until('a single background agent remains visible through foreground work', sharedActivity, text => text === '1 agent running');
  await page(`delete document.documentElement.dataset.codeflareAgents`);
  await until('settlement removes only the count', () => page(`(() => {
    const dock = ${activityRoot}.querySelector('.activity-dock');
    return dock?.checkVisibility() && dock.textContent.includes('bash') && !dock.textContent.includes('agent');
  })()`), Boolean);
  await page(`document.documentElement.dataset.codeflareAgents = '1 agent running';
    ${activityRoot}.host.activity = window.savedActivity; delete window.savedActivity`);
  await until('idle composer keeps the remaining agent', agentBadge, text => text === '1 agent running');
  // A continuing CI monitor sends no new count when parent compaction ends.
  await page(`window.beforeCompact = ${activityRoot}.host.status;
    ${activityRoot}.host.status = { ...window.beforeCompact, isCompacting: true }`);
  await until('compaction shares the badge with the last agent', () => sharedActivity('compacting'), text => text === '1 agent running');
  await page(`${activityRoot}.host.status = window.beforeCompact; delete window.beforeCompact`);
  await until('the same agent remains visible after compaction', agentBadge, text => text === '1 agent running');
  await page(`delete document.documentElement.dataset.codeflareAgents`);
  await until('settled agents leave no badge', agentBadge, text => text === null);

  const workflowEditor = "document.querySelector('pi-web-app')?.shadowRoot?.querySelector('prompt-editor')";
  const workflowButtons = `((${workflowEditor})?.shadowRoot)`;
  const workflowButton = label => `${workflowButtons}?.querySelector('button[aria-label="${label}"]')`;
  const validatorButton = workflowButton('Validator');
  const waitForWorkflowButtons = () => until('Reasoning → Todo → Validator → Loop → Goal, disabled before a state snapshot', () => page(`(() => {
    const thinking = ${workflowButtons}?.querySelector('[data-composer-action="thinking"]');
    const loop = ${workflowButton('Loop')};
    const goal = ${workflowButton('Goal')};
    const todo = ${workflowButton('Tasks & Graphs')};
    const validator = ${validatorButton};
    return !!todo && !!validator && !!loop && !!goal && thinking?.nextElementSibling === todo && todo.nextElementSibling === validator
      && validator.nextElementSibling === loop && loop.nextElementSibling === goal && validator.disabled
      && validator.querySelector('path')?.getAttribute('d') === 'M18,11H14.82C14.4,9.84 13.3,9 12,9C10.7,9 9.6,9.84 9.18,11H6C5.67,11 4,10.9 4,9V8C4,6.17 5.54,6 6,6H16.18C16.6,7.16 17.7,8 19,8A3,3 0 0,0 22,5A3,3 0 0,0 19,2C17.7,2 16.6,2.84 16.18,4H6C4.39,4 2,5.06 2,8V9C2,11.94 4.39,13 6,13H9.18C9.6,14.16 10.7,15 12,15C13.3,15 14.4,14.16 14.82,13H18C18.33,13 20,13.1 20,15V16C20,17.83 18.46,18 18,18H7.82C7.4,16.84 6.3,16 5,16A3,3 0 0,0 2,19A3,3 0 0,0 5,22C6.3,22 7.4,21.16 7.82,20H18C19.61,20 22,18.93 22,16V15C22,12.07 19.61,11 18,11M19,4A1,1 0 0,1 20,5A1,1 0 0,1 19,6A1,1 0 0,1 18,5A1,1 0 0,1 19,4M5,20A1,1 0 0,1 4,19A1,1 0 0,1 5,18A1,1 0 0,1 6,19A1,1 0 0,1 5,20Z'
      && /task/i.test(validator.ariaDescription) && /check/i.test(validator.ariaDescription)
      && todo.disabled && loop.disabled && goal.disabled
      && todo.ariaDescription === 'Tasks & Graphs' && loop.ariaDescription === 'Enable loop for active To-Do tasks'
      && goal.ariaDescription === 'Create a goal for the agent to work against';
  })()`), Boolean);
  async function checkHelp(expression, touch = false) {
    const result = await page(`(async () => {
      const button = ${expression};
      const event = type => button.dispatchEvent(new PointerEvent(type, { pointerType: '${touch ? 'touch' : 'mouse'}', isPrimary: true, button: 0, pointerId: 5 }));
      const active = button.ariaPressed;
      if (${touch}) { event('pointerdown'); await new Promise(resolve => setTimeout(resolve, 600)); }
      else event('pointerenter');
      const tip = document.querySelector('.codeflare-workflow-tip');
      const box = tip?.getBoundingClientRect();
      const scaled = tip && Math.abs(parseFloat(getComputedStyle(tip).fontSize) - 14 * (Number(getComputedStyle(document.documentElement).getPropertyValue("--codeflare-ui-scale")) || 1)) < 0.1;
      const fits = tip?.textContent === button.ariaDescription && box?.width > 0 && box.left >= 0 && box.top >= 0 && box.right <= innerWidth && box.bottom <= innerHeight;
      if (${touch}) { event('pointerup'); button.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })); }
      else event('pointerleave');
      return scaled && fits && button.ariaPressed === active && !tip?.isConnected;
    })()`);
    assert.equal(result, true, 'workflow help matches the button, stays visible and does not activate it');
  }
  progress.step = 'composer workflow controls';
  await waitForWorkflowButtons();
  // Exercise the real plugin's withdrawal and fresh publication without
  // remounting the composer. The wrapper tests own socket replacement.
  const activeFlags = { codeflareTodoState: 'active', codeflareValidatorState: 'enabled', codeflareLoopState: 'enabled', codeflareGoalState: 'active' };
  for (const available of [true, false, true]) {
    await page(`(() => {
      const flags = ${JSON.stringify(activeFlags)};
      const state = document.documentElement.dataset;
      if (${available}) Object.assign(state, flags);
      else for (const key of Object.keys(flags)) delete state[key];
    })()`);
    await until('all four controls follow current workflow confirmation: ' + available, () => page(`[
      ${workflowButton('Tasks & Graphs')}, ${validatorButton}, ${workflowButton('Loop')}, ${workflowButton('Goal')}
    ].every(button => button && button.disabled === ${!available} && button.ariaPressed === '${available}')`), Boolean);
  }
  await page(`(() => {
    const root = document.documentElement;
    root.style.setProperty('--codeflare-prompt-focus', '#123456');
    root.dataset.codeflareTodoState = 'none';
    root.dataset.codeflareValidatorState = 'paused';
    root.dataset.codeflareLoopState = 'enabled';
    root.dataset.codeflareGoalState = 'none';
  })()`);
  await until('confirmed state controls the accent and pressed state', () => page(`(() => {
    const loop = ${workflowButton('Loop')}, goal = ${workflowButton('Goal')};
    if (!loop || !goal) return false;
    const active = getComputedStyle(loop), inactive = getComputedStyle(goal);
    return !loop.disabled && !goal.disabled && loop.getAttribute('aria-pressed') === 'true'
      && goal.getAttribute('aria-pressed') === 'false' && active.backgroundColor !== inactive.backgroundColor
      && active.color !== 'rgb(18, 52, 86)' && inactive.color !== 'rgb(18, 52, 86)';
  })()`), Boolean);
  await checkHelp(workflowButton('Tasks & Graphs'));
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
  try {
    await until('phone composer controls are visible and reachable', () => page(`(() => {
      const root = ${workflowButtons};
      const controls = [root?.querySelector('[data-composer-action="thinking"]'), ${workflowButton('Tasks & Graphs')}, ${validatorButton}, ${workflowButton('Loop')}, ${workflowButton('Goal')}];
      return controls.every(button => {
        if (!button?.checkVisibility({ opacityProperty: true, visibilityProperty: true }) || button.disabled) return false;
        const { left, right, top, bottom, width, height } = button.getBoundingClientRect();
        return width > 0 && height > 0 && left >= 0 && right <= innerWidth && top >= 0 && bottom <= innerHeight
          && button.contains(root.elementFromPoint(left + width / 2, top + height / 2));
      });
    })()`), Boolean);
    for (const label of ['Tasks & Graphs', 'Validator', 'Loop', 'Goal']) await checkHelp(workflowButton(label), true);
    const directory = process.env.CI_PI_WEB_COMPOSER_SCREENSHOTS;
    if (directory) {
      await mkdir(directory, { recursive: true });
      const { data } = await send('Page.captureScreenshot', { format: 'png' });
      await writeFile(join(directory, 'phone-composer.png'), Buffer.from(data, 'base64'));
    }
  } finally {
    await send('Emulation.clearDeviceMetricsOverride');
    await afterRender();
  }
  await verifyComposerFit();
  async function verifyComposerFit() {
    for (const width of [320, 390, 640, 1024]) {
      await send('Emulation.setDeviceMetricsOverride', { width, height: 840, deviceScaleFactor: 1, mobile: false });
      try {
        await afterRender();
        await page(`window.savedActivity = ${activityRoot}.host.activity;
          ${activityRoot}.host.activity = { phase: 'active', label: 'running tool', detail: 'bash ' + 'long command '.repeat(30) };
          document.documentElement.dataset.codeflareAgents = '1 agent running'`);
        await until('foreground and single agent fit at ' + width, sharedActivity, text => text === '1 agent running');
        await page(`document.documentElement.dataset.codeflareAgents = '2 agents running · 1 queued'`);
        await until('foreground and mixed counts fit at ' + width, sharedActivity, text => text === '2 agents running · 1 queued');
        await page(`delete document.documentElement.dataset.codeflareAgents;
          ${activityRoot}.host.activity = window.savedActivity; delete window.savedActivity`);
        const geometry = await page(`(async () => {
          const editor = ${workflowEditor}, root = editor.shadowRoot;
          const saved = { canSteer: editor.canSteer, isCompacting: editor.isCompacting, canStop: editor.canStop };
          const visible = action => !!root.querySelector('[data-composer-action="' + action + '"]')?.checkVisibility();
          const output = [];
          try {
            for (const [canSteer, isCompacting] of [[false, false], [true, false], [false, true]]) {
              Object.assign(editor, { canSteer, canStop: canSteer, isCompacting });
              await editor.updateComplete;
              const controls = [...root.querySelectorAll('.ui-composer-toolbar button')].filter(button => button.checkVisibility());
              const fits = controls.every(button => {
                const box = button.getBoundingClientRect();
                return box.width > 0 && box.left >= 0 && box.right <= innerWidth + 0.5
                  && button.contains(root.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
              });
              output.push([fits, visible('send'), visible('queue'), visible('steer'), visible('stop')]);
            }
            return output;
          } finally { Object.assign(editor, saved); await editor.updateComplete; }
        })()`);
        assert.deepEqual(geometry, [[true, true, false, false, true], [true, false, width > 640, true, true],
          [true, false, true, false, true]], 'only duplicate queue action may collapse at ' + width);
      } finally { await send('Emulation.clearDeviceMetricsOverride'); await afterRender(); }
    }
  }
  const enter = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 };
  // Pass the browser object and options to fixed code, rather than composing a
  // new script from selector and readiness expressions.
  const inspectButton = async (expression, { scrolled = false, focus = false } = {}) => {
    const receiver = await send('Runtime.evaluate', { expression: scrolled ? 'document' : expression });
    if (receiver.exceptionDetails) throw Error(receiver.exceptionDetails.exception?.description ?? receiver.exceptionDetails.text);
    const { objectId } = receiver.result;
    if (!objectId) return { focused: false, state: { reason: 'button missing' } };
    try {
      const { result, exceptionDetails } = await send('Runtime.callFunctionOn', {
        objectId,
        arguments: [{ value: { scrolled, focus } }],
        returnByValue: true,
        functionDeclaration: `function ({ scrolled, focus }) {
          const chat = scrolled ? this.querySelector('pi-web-app')?.shadowRoot?.querySelector('#fixture-scrolled-reply') : null;
          const row = chat?.shadowRoot?.querySelector('article[data-speaker="assistant"]:not(:has(formatted-text.codeflare-questionnaire))');
          const button = scrolled ? row?.querySelector('pi-message-actions-menu')?.shadowRoot?.querySelector('button[aria-controls="actions"]') : this;
          const readState = () => {
            if (!row) return { reason: 'reply row missing' };
            if (!button) return { reason: 'reply trigger missing' };
            const box = button.getBoundingClientRect();
            const transcript = chat.shadowRoot.querySelector('.chat');
            const clip = transcript.getBoundingClientRect();
            const painted = button.checkVisibility({ visibilityProperty: true, opacityProperty: true });
            return { left: box.left, top: box.top, direction: getComputedStyle(button).direction,
              scrollTop: transcript.scrollTop, button: box.toJSON(), transcript: clip.toJSON(),
              reason: painted ? undefined : 'reply trigger not painted',
              ready: painted && transcript.scrollTop > 0 && box.width > 0 && box.height > 0
                && box.left >= Math.max(0, clip.left) && box.right <= Math.min(innerWidth, clip.right)
                && box.top >= Math.max(0, clip.top) && box.bottom <= Math.min(innerHeight, clip.bottom)
                && box.top < innerHeight / 3 };
          };
          let state = scrolled ? readState() : undefined;
          if (!focus || (scrolled ? !state.ready : !button.checkVisibility())) return { focused: false, state };
          button.focus({ preventScroll: scrolled });
          if (scrolled) state = readState();
          return { focused: (!scrolled || state.ready) && document.hasFocus() && button.getRootNode().activeElement === button, state };
        }`,
      });
      if (exceptionDetails) throw Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
      return result.value;
    } finally {
      await send('Runtime.releaseObject', { objectId });
    }
  };
  const press = async (expression, { scrolled = false } = {}) => {
    await send('Emulation.setFocusEmulationEnabled', { enabled: true });
    const focused = await inspectButton(expression, { scrolled, focus: true });
    assert.ok(focused.focused, 'Cannot focus test button: ' + JSON.stringify(focused.state));
    // Unlike the custom history-row keydown handler, native buttons need the
    // Enter character event synthesized by CDP from the keydown text.
    await send('Input.dispatchKeyEvent', { type: 'keyDown', ...enter, text: '\r', unmodifiedText: '\r' });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', ...enter });
  };
  const inputOffset = sessionWrites.length;
  const todoPanel = `(${workflowEditor})?.shadowRoot?.querySelector('[data-ui-context="composer-todo"]')`;
  await page(`(() => {
    document.addEventListener('codeflare-todo-open', event => {
      window.fixtureTodoRequest = event.detail.requestId;
      window.fixtureTodoAllowsReconnect = event.detail.allowReconnect;
      if (window.fixtureTodoDelay) return;
      window.fixtureTodoReply = {
        requestId: event.detail.requestId, revision: 'fixture',
        tasks: window.fixtureTodoUnavailable ? null : document.documentElement.dataset.codeflareTodoState === 'none' ? [] : [
          { id: 2, subject: 'Review <scope>', status: 'in_progress', blockedBy: [] },
          { id: 3, subject: 'Deploy', status: 'in_progress', blockedBy: [2] },
          { id: 1, subject: 'Open PR', status: 'completed', blockedBy: [] },
          ...Array.from({ length: window.fixtureTodoLong ? 22 : 0 }, (_, i) =>
            ({ id: i + 4, subject: i === 4 ? 'The seventh task has a long title that must wrap across several lines' : 'Task ' + i, status: 'pending', blockedBy: [] })),
        ].filter(task => window.fixtureTodoCount !== 2 || task.id !== 3).slice(0, window.fixtureTodoCount)
      };
      document.dispatchEvent(new CustomEvent('codeflare-todo-list', { detail: window.fixtureTodoReply }));
    });
  })()`);
  // Restore document tokens lost on reload and install the shadow-scoped surface rule.
  await applyFixtureGraphite(page);
  await page(`(() => {
    const root = (${workflowEditor}).shadowRoot;
    const theme = new CSSStyleSheet();
    theme.replaceSync(${JSON.stringify(palette)});
    root.adoptedStyleSheets = [...root.adoptedStyleSheets, theme];
  })()`);
  // Public icon identities: unmodified MDI 7.4.47 paths (Apache-2.0).
  const expectedTodoIcons = {
    "Review <scope>": "M8,5.14V19.14L19,12.14L8,5.14Z",
    "Deploy": "M14,19H18V5H14M6,19H10V5H6V19Z",
    "Open PR": "M9,20.42L2.79,14.21L5.62,11.38L9,14.77L18.88,4.88L21.71,7.71L9,20.42Z",
    "Update Tasks": "M21,10.12H14.22L16.96,7.3C14.23,4.6 9.81,4.5 7.08,7.2C4.35,9.91 4.35,14.28 7.08,17C9.81,19.7 14.23,19.7 16.96,17C18.32,15.65 19,14.08 19,12.1H21C21,14.08 20.12,16.65 18.36,18.39C14.85,21.87 9.15,21.87 5.64,18.39C2.14,14.92 2.11,9.28 5.62,5.81C9.13,2.34 14.76,2.34 18.27,5.81L21,3V10.12M12.5,8V12.25L16,14.33L15.28,15.54L11,13V8H12.5Z",
    "+ New Task": "M19,13H13V19H11V13H5V11H11V5H13V11H19V13Z"
  };
  for (const [label, text] of [
    ['+ New Task', 'create a new todo task: '],
    ['Update Tasks', 'update and consolidate tasks if necessary, delete completed tasks'],
  ]) {
    await page(`document.documentElement.dataset.codeflareTodoState = 'active';
      (${workflowEditor}).replaceText('Keep my task note');`);
    await press(workflowButton('Tasks & Graphs'));
    await until('Todo opens a stock popup without editing the draft', () => page(`(() => {
      const popup = ${todoPanel};
      return popup?.matches(':popover-open') && !(${workflowEditor}).view.hasFocus
        && (${workflowEditor}).view.state.doc.toString() === 'Keep my task note';
    })()`), Boolean);
    const action = `[...(${todoPanel}).querySelectorAll('button')].find(button => button.getAttribute('aria-label') === ${JSON.stringify(label)})`;
    const rendered = await page(`(${todoPanel}).textContent`);
    assert.match(rendered, /Review <scope>/);
    assert.match(rendered, /Blocked/);
    assert.match(rendered, /Complete/);
    const appearance = await page(`(() => {
      const popup = ${todoPanel};
      const rows = [...popup.querySelectorAll('div')].filter(row => row.firstElementChild?.matches('svg') && row.querySelector('span span'));
      const icons = Object.fromEntries(rows.map(row => [row.querySelector('span span').textContent, row.querySelector('svg path')?.getAttribute('d')]));
      for (const button of popup.querySelectorAll('button')) icons[button.getAttribute('aria-label')] = button.querySelector('svg path')?.getAttribute('d');
      const title = rows[0].querySelector('span span');
      const details = title.nextElementSibling;
      const opaque = element => {
        for (let node = element; node && node !== popup; node = node.parentElement) {
          if (getComputedStyle(node).opacity !== '1') return false;
        }
        return true;
      };
      const foreground = [...popup.querySelectorAll('strong, span, svg, svg path')];
      return { icons, background: getComputedStyle(popup).backgroundColor, opacity: getComputedStyle(popup).opacity,
        title: getComputedStyle(title).color, details: getComputedStyle(details).color, foregroundOpaque: foreground.every(opaque) };
    })()`);
    assert.deepEqual(appearance.icons, expectedTodoIcons);
    assert.equal(appearance.background, 'rgba(25, 31, 35, 0.9)');
    assert.equal(appearance.opacity, '1');
    assert.equal(appearance.foregroundOpaque, true, 'Todo text and glyphs are opaque through their wrappers');
    assert.equal(appearance.details, 'rgb(170, 170, 170)', 'secondary details use Graphite muted text');
    assert.notEqual(appearance.details, appearance.title);
    await press(action);
    const draft = `Keep my task note\n${text}`;
    await until('Todo action appends, closes and focuses without sending', () => page(`(() => {
      const view = (${workflowEditor}).view;
      return !(${todoPanel})?.matches(':popover-open') && view.hasFocus && view.state.doc.toString() === ${JSON.stringify(draft)}
        && view.state.selection.main.head === ${draft.length};
    })()`), Boolean);
  }
  await page(`document.documentElement.dataset.codeflareValidatorState = 'enabled';
    window.fixtureTodoDelay = true; (${workflowEditor}).replaceText('Keep my task note');`);
  await press(workflowButton('Tasks & Graphs'));
  const reason = 'Missing <login> evidence.';
  await page(`document.dispatchEvent(new CustomEvent('codeflare-todo-list', { detail: {
    requestId: window.fixtureTodoRequest, revision: 'validator', tasks: [
      { id: 1, subject: 'Fix redirect', status: 'pending', blockedBy: [], validation: 'reopened', reason: ${JSON.stringify(reason)} },
      { id: 2, subject: 'Lint', status: 'completed', blockedBy: [], validation: 'accepted' },
      { id: 3, subject: 'Routing', status: 'completed', blockedBy: [], validation: 'checking' },
      { id: 4, subject: 'Screenshot', status: 'completed', blockedBy: [], validation: 'unverified', reason: 'Missing phone evidence.' },
    ] } })); window.fixtureTodoDelay = false;`);
  await until('Todo shows the reason as text against the right task, not a child message', () => page(`(() => {
    const panel = ${todoPanel};
    const rows = [...panel.querySelectorAll('.codeflare-todo-row')].map(row => row.innerText);
    return panel.matches(':popover-open') && !panel.querySelector('login')
      && rows.some(text => text.includes('Fix redirect') && text.includes(${JSON.stringify(reason)}) && /reopened/i.test(text))
      && rows.some(text => text.includes('Lint') && /accepted/i.test(text))
      && rows.some(text => text.includes('Routing') && /checking/i.test(text))
      && rows.some(text => text.includes('Screenshot') && /unverified/i.test(text) && text.includes('Missing phone evidence.'));
  })()`), Boolean);
  await press(`(${todoPanel}).querySelector('[aria-label="Update Tasks"]')`);
  await until('Update Tasks preserves the draft and protects unaccepted work', () => page(`(${workflowEditor}).view.state.doc.toString()`),
    draft => draft === 'Keep my task note\nreview open tasks, delete completed tasks that passed Validator or never required validation');
  await page(`document.documentElement.dataset.codeflareTodoState = 'none'; (${workflowEditor}).replaceText('');`);
  await press(workflowButton('Tasks & Graphs'));
  assert.equal(await page(`(${workflowEditor}).view.state.doc.toString()`),
    'create todos from open work and unfinished tasks, delete completed tasks that passed Validator or never required validation');
  await page(`document.documentElement.dataset.codeflareValidatorState = 'paused'`);
  const idleDraft = 'Keep my task note\ncreate todos from open work and unfinished tasks, delete completed tasks';
  await page(`document.documentElement.dataset.codeflareTodoState = 'none';
    window.fixtureTodoRequest = undefined; (${workflowEditor}).replaceText('Keep my task note');`);
  await press(workflowButton('Tasks & Graphs'));
  await until('Inactive Todo appends the draft without opening or reading tasks', () => page(`(() => {
    const view = (${workflowEditor}).view;
    return !(${todoPanel}) && window.fixtureTodoRequest === undefined && view.hasFocus
      && view.state.doc.toString() === ${JSON.stringify(idleDraft)} && view.state.selection.main.head === ${idleDraft.length};
  })()`), Boolean);
  await page(`(${workflowEditor}).replaceText('');`);
  assert.deepEqual(sessionWrites.slice(inputOffset), [], 'Todo popover never submits a prompt');
  await page(`document.documentElement.dataset.codeflareTodoState = 'active';`);
  await press(workflowButton('Tasks & Graphs'));
  await until('Todo shows tasks before branch invalidation', () => page(`(${todoPanel})?.textContent.includes('Review <scope>')`), Boolean);
  await page(`(() => {
    const requestId = window.fixtureTodoRequest;
    window.fixtureTodoDelay = true;
    document.dispatchEvent(new CustomEvent('codeflare-todo-invalidated', { detail: { requestId } }));
    document.dispatchEvent(new CustomEvent('codeflare-todo-list', { detail: { requestId, revision: 'old',
      tasks: [{ id: 2, subject: 'Late old row', status: 'in_progress', blockedBy: [] }] } }));
  })()`);
  await until('Invalidation clears old rows before refresh and ignores a delayed old reply', () => page(`(() => {
    const popup = ${todoPanel};
    return popup?.matches(':popover-open') && popup.textContent.includes('Loading tasks')
      && !/Review <scope>|Late old row/.test(popup.textContent) && !popup.querySelector('button');
  })()`), Boolean);
  await page(`(() => {
    document.dispatchEvent(new CustomEvent('codeflare-todo-list', { detail: { requestId: window.fixtureTodoRequest,
      revision: 'new', tasks: [{ id: 5, subject: 'New branch row', status: 'pending', blockedBy: [] }] } }));
    window.fixtureTodoDelay = false;
  })()`);
  await until('Open Todo replaces its list with the current branch only', () => page(`(() => {
    const popup = ${todoPanel};
    return popup?.textContent.includes('New branch row') && !/Review <scope>|Late old row/.test(popup.textContent);
  })()`), Boolean);
  const clickAt = async (x, y) => {
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
  };
  const todoTogglePoint = await page(`(() => {
    const box = (${workflowButton('Tasks & Graphs')}).getBoundingClientRect();
    return [box.x + box.width / 2, box.y + box.height / 2];
  })()`);
  const requestBeforeToggle = await page('window.fixtureTodoRequest');
  await clickAt(...todoTogglePoint);
  await afterRender();
  assert.equal(await page(`!(${todoPanel}) && window.fixtureTodoRequest === ${JSON.stringify(requestBeforeToggle)}`), true,
    'Pointer activation of the open Todo trigger closes without issuing another read');
  await clickAt(...todoTogglePoint);
  await until('The next Todo click can open normally', () => page(`(${todoPanel})?.matches(':popover-open')`), Boolean);
  const requestBeforeLightDismiss = await page('window.fixtureTodoRequest');
  const [toggleX, toggleY] = todoTogglePoint;
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: toggleX, y: toggleY, button: 'left', buttons: 1, clickCount: 1 });
  // Exercise engines that light-dismiss before dispatching the trigger click.
  await page(`(${todoPanel})?.hidePopover()`);
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: toggleX, y: toggleY, button: 'left', buttons: 0, clickCount: 1 });
  await afterRender();
  assert.equal(await page(`!(${todoPanel}) && window.fixtureTodoRequest === ${JSON.stringify(requestBeforeLightDismiss)}`), true,
    'A trigger gesture that started while open must not reopen after native dismissal');
  await clickAt(...todoTogglePoint);
  await until('Todo can open again after native dismissal', () => page(`(${todoPanel})?.matches(':popover-open')`), Boolean);
  const dismissTodo = async () => {
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape' });
    await until('Escape dismisses Todo and restores trigger focus', () => page(`!(${todoPanel})?.matches(':popover-open') &&
      (${workflowEditor}).shadowRoot.activeElement === (${workflowButton('Tasks & Graphs')})`), Boolean);
  };
  await dismissTodo();
  await page(`window.fixtureTodoCount = 2; (${workflowEditor}).replaceText('Keep this draft');`);
  await press(workflowButton('Tasks & Graphs'));
  await until('Two rows fit without scrolling or empty space', () => page(`(() => {
    const popup = ${todoPanel};
    const subjects = [...(popup?.querySelectorAll('span > span:first-child') ?? [])];
    const list = subjects[0]?.parentElement.parentElement.parentElement;
    return popup?.matches(':popover-open') && subjects.length === 2 && list.scrollHeight === list.clientHeight
      && popup.getBoundingClientRect().bottom - list.lastElementChild.getBoundingClientRect().bottom < 12;
  })()`), Boolean);
  const liveTodoRequest = await page('window.fixtureTodoRequest');
  await page(`(() => {
    window.fixtureOpenTodo = ${todoPanel};
    window.fixtureOpenTodoList = window.fixtureOpenTodo.lastElementChild;
    window.fixtureTodoDelay = true;
    document.documentElement.dataset.codeflareTodoState = 'none';
  })()`);
  await afterRender();
  assert.equal(await page(`window.fixtureOpenTodo.lastElementChild === window.fixtureOpenTodoList
    && !window.fixtureOpenTodo.querySelector('button') && window.fixtureTodoRequest === ${JSON.stringify(liveTodoRequest)}`), true,
    'Confirmed flags alone hide unavailable actions without replacing the list or request');
  await page(`document.documentElement.dataset.codeflareTodoState = 'active';`);
  await afterRender();
  assert.equal(await page('window.fixtureTodoRequest'), liveTodoRequest, 'Confirmed flags alone do not request tasks');
  assert.equal(await page(`!!window.fixtureOpenTodo.querySelector('button')`), false,
    'Returning active flags cannot offer actions until a confirmed active list arrives');
  const renewedTodoRequest = await page(`(() => {
    document.dispatchEvent(new CustomEvent('codeflare-todo-invalidated', { detail: { requestId: window.fixtureTodoRequest } }));
    const requestId = window.fixtureTodoRequest;
    document.documentElement.dataset.codeflareTodoState = 'none';
    return requestId;
  })()`);
  assert.notEqual(renewedTodoRequest, liveTodoRequest, 'Matching invalidation renews the request');
  await afterRender();
  assert.equal(await page('window.fixtureTodoRequest'), renewedTodoRequest, 'Changed flags do not replace the renewed request');
  await until('Branch invalidation keeps the popup open while clearing the old view', () => page(`(() => {
    const popup = ${todoPanel};
    return popup === window.fixtureOpenTodo && popup?.matches(':popover-open') && popup.textContent.includes('Loading tasks…')
      && !popup.querySelector('button') && !popup.textContent.includes('Review <scope>');
  })()`), Boolean);
  await page(`(() => {
    document.dispatchEvent(new CustomEvent('codeflare-todo-list', { detail: { requestId: window.fixtureTodoRequest,
      revision: 'idle', tasks: [{ id: 2, subject: 'Review <scope>', status: 'completed', blockedBy: [] },
        { id: 1, subject: 'Open PR', status: 'completed', blockedBy: [] }] } }));
    window.fixtureTodoDelay = false;
  })()`);
  await until('The same popup shows the confirmed completed row and hides actions', () => page(`(() => {
    const popup = ${todoPanel};
    return popup === window.fixtureOpenTodo && popup?.matches(':popover-open') && !popup.querySelector('button')
      && popup.textContent.includes('0 open · 2 done') && popup.textContent.includes('Review <scope>')
      && popup.textContent.includes('Complete') && !/In progress|Deploy|Loading tasks/.test(popup.textContent);
  })()`), Boolean);
  const retiredRequest = await page(`(() => {
    const requestId = window.fixtureTodoRequest;
    delete document.documentElement.dataset.codeflareTodoState;
    delete document.documentElement.dataset.codeflareLoopState;
    delete document.documentElement.dataset.codeflareGoalState;
    document.dispatchEvent(new CustomEvent('codeflare-todo-invalidated', {
      detail: { requestId, revoked: true, reconnecting: true },
    }));
    document.dispatchEvent(new CustomEvent('codeflare-todo-list', { detail: { requestId,
      revision: 'retired-branch', tasks: [{ id: 1, subject: 'Retired branch task', status: 'pending', blockedBy: [] }] } }));
    return requestId;
  })()`);
  await until('Unavailable state keeps the same popup but removes confirmed rows', () => page(`(() => {
    const popup = ${todoPanel};
    return popup === window.fixtureOpenTodo && popup?.matches(':popover-open') && !popup.querySelector('button')
      && popup.textContent.includes('Tasks unavailable') && !popup.textContent.includes('Retired branch task')
      && !popup.textContent.includes('Review <scope>') && ${workflowButton('Loop')}?.disabled && ${workflowButton('Goal')}?.disabled;
  })()`), Boolean);
  assert.equal(await page('window.fixtureTodoRequest'), retiredRequest, 'No reads before a fresh workflow snapshot');
  await page(`Object.assign(document.documentElement.dataset, {
    codeflareTodoState: 'none', codeflareLoopState: 'enabled', codeflareGoalState: 'none',
  });`);
  await until('Restored confirmation requests a new view after the old observation was cleared', () => page(`(() => {
    const popup = ${todoPanel};
    return popup === window.fixtureOpenTodo && popup?.matches(':popover-open') && popup.textContent.includes('0 open · 0 done')
      && !popup.querySelector('button') && window.fixtureTodoRequest !== ${JSON.stringify(retiredRequest)}
      && window.fixtureTodoAllowsReconnect === false;
  })()`), Boolean);
  const exhaustedRequest = await page(`(() => {
    const requestId = window.fixtureTodoRequest;
    document.dispatchEvent(new CustomEvent('codeflare-todo-list', { detail: {
      requestId, revision: null, tasks: null, exhausted: true,
    } }));
    const root = document.documentElement;
    delete root.dataset.codeflareTodoState;
    delete root.dataset.codeflareLoopState;
    delete root.dataset.codeflareGoalState;
    return requestId;
  })()`);
  await until('Exhausted Todo stays open and workflow controls lose confirmation', () => page(`(() => {
    const popup = ${todoPanel};
    return popup === window.fixtureOpenTodo && popup?.matches(':popover-open') && popup.textContent.includes('Tasks unavailable')
      && !popup.querySelector('button') && ${workflowButton('Loop')}?.disabled && ${workflowButton('Goal')}?.disabled;
  })()`), Boolean);
  await page(`Object.assign(document.documentElement.dataset, {
    codeflareTodoState: 'active', codeflareLoopState: 'enabled', codeflareGoalState: 'none',
  });`);
  await until('Fresh workflow flags restore controls without renewing the exhausted Todo opening', () => page(`(() => {
    const popup = ${todoPanel};
    return popup === window.fixtureOpenTodo && popup?.matches(':popover-open') && popup.textContent.includes('Tasks unavailable')
      && !popup.querySelector('button') && window.fixtureTodoRequest === ${JSON.stringify(exhaustedRequest)}
      && !${workflowButton('Loop')}?.disabled && !${workflowButton('Goal')}?.disabled;
  })()`), Boolean);
  await page(`delete document.documentElement.dataset.codeflareTodoState`);
  await afterRender();
  const triggerPoint = await page(`(() => {
    const box = (${workflowButton('Tasks & Graphs')}).getBoundingClientRect();
    return [box.left + box.width / 2, box.top + box.height / 2];
  })()`);
  await clickAt(...triggerPoint);
  await until('Clicking the open Todo trigger closes it without drafting', () => page(`!(${todoPanel}) &&
    (${workflowEditor}).view.state.doc.toString() === 'Keep this draft'`), Boolean);
  const lastTodoRequest = await page('window.fixtureTodoRequest');
  await clickAt(...triggerPoint);
  await afterRender();
  assert.equal(await page(`!(${todoPanel}) && window.fixtureTodoRequest === ${JSON.stringify(lastTodoRequest)}
    && (${workflowEditor}).view.state.doc.toString() === 'Keep this draft'`), true, 'An unconfirmed trigger cannot reopen or draft');
  for (const blocked of [false, true]) {
    await page(`document.documentElement.dataset.codeflareTodoState = 'active'; window.fixtureTodoCount = undefined;`);
    await page(`window.fixtureTodoUnavailable = true; (${workflowEditor}).replaceText('Keep this draft');`);
    await press(workflowButton('Tasks & Graphs'));
    await until('Unavailable Todo does not offer actions or alter draft', () => page(`(() => {
      const popup = ${todoPanel};
      const editor = ${workflowEditor};
      return popup?.matches(':popover-open') && popup.textContent.includes('Tasks unavailable')
        && !popup.querySelector('button') && editor.view.state.doc.toString() === 'Keep this draft'
        && !editor.view.hasFocus;
    })()`), Boolean);
    await page(blocked
      ? `document.documentElement.setAttribute('data-codeflare-workflow-blocked', '')`
      : `delete document.documentElement.dataset.codeflareTodoState`);
    await afterRender();
    await dismissTodo();
    await afterRender();
    assert.equal(await page(`(${workflowEditor}).shadowRoot.activeElement === (${workflowButton('Tasks & Graphs')})`), true,
      'Escape leaves keyboard focus on Todo after state becomes unconfirmed');
    const escapeTodoRequest = await page('window.fixtureTodoRequest');
    await press(workflowButton('Tasks & Graphs'));
    await afterRender();
    assert.equal(await page(`!(${todoPanel}) && window.fixtureTodoRequest === ${JSON.stringify(escapeTodoRequest)}
      && (${workflowEditor}).view.state.doc.toString() === 'Keep this draft'`), true,
      'Enter on the focus-restored unconfirmed Todo cannot reopen or draft');
    await page(`(${workflowButton('Tasks & Graphs')}).blur()`);
    await until('Unconfirmed Todo disables after leaving restored focus', () => page(`(${workflowButton('Tasks & Graphs')}).disabled`), Boolean);
    await page(`document.documentElement.removeAttribute('data-codeflare-workflow-blocked');`);
  }
  await page(`document.documentElement.dataset.codeflareTodoState = 'active'; window.fixtureTodoUnavailable = false; (${workflowEditor}).replaceText('');`);
  try {
    for (const [width, height, compact] of [[1198, 650, false], [820, 650, false], [390, 650, false], [390, 650, true], [390, 330, true]]) {
      await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
      await page(`document.documentElement.toggleAttribute('data-codeflare-chat-compact', ${compact}); window.fixtureTodoLong = true;`);
      await press(workflowButton('Tasks & Graphs'));
      const point = await until(`Todo uses bounded scroll and the correct anchor at ${width}×${height}, compact=${compact}`, () => page(`(() => {
        const popup = ${todoPanel};
        if (!popup?.matches(':popover-open')) return null;
        const bounds = popup.getBoundingClientRect();
        const trigger = (${workflowButton('Tasks & Graphs')}).getBoundingClientRect();
        const editor = ${workflowEditor};
        const sheet = ${width <= 640};
        const surface = getComputedStyle(popup);
        const handle = getComputedStyle(popup, '::before');
        const title = [...popup.querySelectorAll('span')].find(el => el.textContent === 'Review <scope>');
        const style = title && getComputedStyle(title);
        const clearance = sheet ? innerHeight - 44 : trigger.top - 6 - 8;
        const subjects = [...popup.querySelectorAll('span > span:first-child')];
        const rows = subjects.map(subject => subject.parentElement.parentElement);
        const list = rows[0]?.parentElement;
        const seventh = rows[6]?.getBoundingClientRect();
        if (!seventh || !list) return null;
        const listBox = list.getBoundingClientRect();
        const natural = listBox.top - bounds.top + seventh.top - listBox.top + seventh.height / 2;
        const titleBox = popup.querySelector('strong').getBoundingClientRect();
        const countBox = popup.querySelector('strong + span').getBoundingClientRect();
        const actions = [...popup.querySelectorAll('button')];
        const mid = box => box.top + box.height / 2;
        const group = actions[0]?.parentElement;
        if (!group || actions.length !== 2) return null;
        const edges = getComputedStyle(group);
        const pair = group.getBoundingClientRect();
        const divider = getComputedStyle(actions[1]).borderInlineStart;
        if (edges.borderTopStyle !== 'solid' || edges.borderTopWidth !== '1px'
          || ![edges.borderTop, edges.borderBottom, edges.borderLeft, edges.borderRight].every(edge => edge === divider)
          || pair.right >= bounds.right - 1 || pair.left <= countBox.right || pair.bottom >= listBox.top
          || actions[0].getBoundingClientRect().right !== actions[1].getBoundingClientRect().left) return null;
        if (!(bounds.width > 0 && Math.abs(bounds.height - Math.min(natural, clearance)) <= 2
          && (${width} !== 1198 || Math.abs(bounds.bottom - (seventh.top + seventh.height / 2)) <= 2
            && subjects[6].getBoundingClientRect().height > subjects[0].getBoundingClientRect().height)
          && bounds.left >= 0 && bounds.right <= innerWidth && (sheet
            ? bounds.left === 0 && bounds.width === innerWidth && Math.abs(bounds.bottom - innerHeight) <= 1
              && handle.width === '36px' && handle.height === '4px' && surface.borderBottomLeftRadius === '0px'
            : Math.abs(trigger.top - bounds.bottom - 6) <= 1)
          && surface.borderTopLeftRadius === (sheet ? '12px' : '8px')
          && surface.borderTopColor === 'rgb(83, 101, 109)' && getComputedStyle(popup, '::backdrop').backgroundColor === 'rgba(0, 0, 0, 0.5)'
          && style?.fontSize === '14px' && style.fontWeight === '400'
          && [...popup.querySelectorAll('span')].every(label => getComputedStyle(label).fontSize === style.fontSize)
          && Math.abs(mid(countBox) - mid(titleBox)) <= 1
          && rows.every((row, i) => {
            const subjectTop = subjects[i].getBoundingClientRect().top;
            const status = row.lastElementChild.getBoundingClientRect();
            const icon = row.firstElementChild.getBoundingClientRect();
            return Math.abs(status.top - subjectTop) <= 1 && Math.abs(mid(icon) - (subjectTop + 10)) <= 1;
          })
          && !popup.querySelector('[aria-label="Close Tasks"]') && actions.length === 2
          && actions.every(button => {
            const box = button.getBoundingClientRect();
            return button.querySelector('svg') && button.title === button.getAttribute('aria-label')
              && Math.abs(mid(box) - mid(titleBox)) <= 1 && box.width === trigger.width && box.height === trigger.height;
          }) && !editor.view.hasFocus && list.scrollTop === 0 && list.scrollHeight > list.clientHeight)) return null;
        return { x: Math.round(listBox.left + listBox.width / 2), y: Math.round(listBox.top + listBox.height / 2), deltaY: list.scrollHeight };
      })()`), Boolean);
      await send('Input.dispatchMouseEvent', { type: 'mouseWheel', ...point, deltaX: 0 });
      await until('Real wheel input scrolls only the list and keeps both actions in reach', () => page(`(() => {
        const popup = ${todoPanel};
        const bounds = popup.getBoundingClientRect();
        const row = popup.querySelector('span > span:first-child').parentElement.parentElement;
        const actions = [...popup.querySelectorAll('button')];
        return popup.scrollTop === 0 && row.parentElement.scrollTop > 0 && actions.length === 2 && actions.every(action => {
          const box = action.getBoundingClientRect();
          const hit = popup.getRootNode().elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
          return box.height >= 44 && box.top >= bounds.top && box.bottom <= bounds.bottom && action.contains(hit);
        });
      })()`), Boolean);
      if (width === 1198 || height === 330) {
        progress.step = `Tasks & Graphs edits at ${width}×${height}`;
        assert.equal(await page(`(async () => {
          const popup = ${todoPanel}, list = popup.lastElementChild, header = popup.firstElementChild;
          const action = header.querySelector('[aria-label="+ New Task"]');
          const { requestId, tasks } = window.fixtureTodoReply;
          const subject = title => [...list.querySelectorAll('span > span:first-child')].find(el => el.textContent === title);
          const reader = subject('Task 9'), neighbour = subject('Task 10');
          const offset = el => el.closest('.codeflare-todo-row').getBoundingClientRect().top - list.getBoundingClientRect().top;
          const draft = (${workflowEditor}).view.state.doc.toString();
          action.focus({ preventScroll: true });
          list.scrollTop += offset(reader) + 7;
          const initial = offset(reader);
          if (Math.abs(initial + 7) > 1) return 'could not position the reader';
          const update = async (revision, tasks) => {
            document.dispatchEvent(new CustomEvent('codeflare-todo-list', { detail: { requestId, revision, tasks } }));
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            if (popup !== ${todoPanel} || !popup.matches(':popover-open') || popup.lastElementChild !== list
              || popup.firstElementChild !== header || popup.getRootNode().activeElement !== action
              || window.fixtureTodoRequest !== requestId || (${workflowEditor}).view.state.doc.toString() !== draft
              || popup.textContent.includes('Loading tasks') || popup.scrollTop !== 0) throw Error('Todo lost its open surface or focus on ' + revision);
          };
          const changed = tasks.map(task => task.id === 12 ? { ...task, subject: 'A much longer title '.repeat(8) } : task);
          await update('edit', changed);
          if (subject('Task 8') || subject('Task 9') !== reader || Math.abs(offset(reader) - initial) > 1) return 'edit';
          changed.splice(11, 0, { id: 26, subject: 'Added', status: 'pending', blockedBy: [] });
          await update('insert', changed);
          if (!subject('Added') || Math.abs(offset(reader) - initial) > 1) return 'insert';
          await update('delete', tasks.filter(task => task.id !== 13));
          if (subject('Task 9') || subject('Added') || subject('Task 10') !== neighbour || Math.abs(offset(neighbour) - initial) > 1) return 'delete';
          await update('shrink', tasks.filter(task => task.id <= 14 && task.id !== 13 && task.id !== 1));
          if (list.scrollTop <= 0 || Math.abs(list.scrollTop + list.clientHeight - list.scrollHeight) > 1) return 'clamp';
          await update('restore', tasks);
          return true;
        })()`), true, 'Live Todo edits, insertions, deletion and shrink preserve the mounted list, reader and focused action');
        completed.push(`tasks-${width}`);
      }
      if (width === 1198) {
        assert.equal(await page(`(() => {
          const popup = ${todoPanel};
          const list = popup.lastElementChild;
          const first = list.firstElementChild;
          const scroll = list.scrollTop;
          document.dispatchEvent(new CustomEvent('codeflare-todo-list', { detail: {
            ...window.fixtureTodoReply, revision: 'same-content-refresh'
          } }));
          return scroll > 0 && popup.lastElementChild === list && list.firstElementChild === first && list.scrollTop === scroll;
        })()`), true, 'An unchanged task reply preserves the rendered rows and scroll offset');
        const outside = await page(`(() => {
          const draft = (${workflowEditor}).shadowRoot.querySelector('.cm-content').getBoundingClientRect();
          const popup = (${todoPanel}).getBoundingClientRect();
          return [Math.max(draft.left + 6, popup.right + 8), draft.top + 6];
        })()`);
        await clickAt(...outside);
        await until('Clicking the exposed draft dismisses Todo', () => page(`!(${todoPanel}) && (${workflowEditor}).view.hasFocus`), Boolean);
      } else await dismissTodo();
    }
  } finally {
    await page(`document.documentElement.removeAttribute('data-codeflare-chat-compact'); window.fixtureTodoLong = false;`);
    await send('Emulation.clearDeviceMetricsOverride');
    await afterRender();
  }
  if (qualifying) return;
  // Combine the stock popup and the deployed parent CSS with a visible restore notice.
  try {
    for (const [width, height, touch] of [[760, 400, true], [390, 400, true], [620, 500, false], [760, 400, false]]) {
      await send('Emulation.setTouchEmulationEnabled', { enabled: touch });
      await page(`(() => {
        const viewport = document.createElement('iframe');
        viewport.id = 'todo-restore-fixture';
        viewport.style.cssText = 'position:fixed;left:0;top:0;z-index:10000;border:0;width:${width}px;height:${height}px';
        viewport.srcdoc = ${JSON.stringify(compactCloneFixture)};
        document.body.appendChild(viewport);
      })()`);
      const viewport = "document.querySelector('#todo-restore-fixture')";
      await until('Restore fixture loads its workspace', () => page(`!!(${viewport})?.contentDocument?.querySelector('.repository-restore-notice')`), Boolean);
      await page(`(() => {
        const host = ${viewport};
        if (host.contentWindow.matchMedia('(pointer: coarse)').matches !== ${touch}) throw Error('Wrong restore fixture pointer mode');
        const doc = host.contentDocument;
        const workspace = doc.querySelector('.layout-workspace--chat');
        workspace.removeAttribute('data-chat-compact');
        workspace.style.removeProperty('--chat-compact-height');
        const frame = doc.querySelector('.pi-web-chat__frame');
        const activeChat = doc.createElement('div');
        activeChat.className = 'pi-web-chat--active';
        frame.before(activeChat);
        activeChat.appendChild(frame);
        frame.src = ${JSON.stringify(app(bound))};
      })()`);
      const frame = `(${viewport}).contentDocument.querySelector('.pi-web-chat--active .pi-web-chat__frame')`;
      const doc = `(${frame}).contentDocument`;
      const editor = `(${doc})?.querySelector('pi-web-app')?.shadowRoot?.querySelector('prompt-editor')`;
      const trigger = `(${editor})?.shadowRoot?.querySelector('button[aria-label="Tasks & Graphs"]')`;
      await until('Stock composer is ready under a visible restore notice', () => page(`!!(${trigger}) && !!(${editor}).view`), Boolean);
      await page(`(() => {
        const frame = ${frame}, doc = ${doc};
        doc.addEventListener('codeflare-todo-fit', event => {
          if (typeof event.detail.open === 'boolean') frame.toggleAttribute('data-codeflare-todo-open', event.detail.open);
        });
        doc.addEventListener('codeflare-todo-open', event => doc.dispatchEvent(new CustomEvent('codeflare-todo-list', { detail: {
          requestId: event.detail.requestId, revision: 'restore', tasks: Array.from({ length: 10 }, (_, i) =>
            ({ id: i + 1, subject: 'Restore fixture task ' + i, status: 'pending', blockedBy: [] }))
        } })));
        doc.documentElement.dataset.codeflareTodoState = 'active';
      })()`);
      await until('Todo can open in the restore fixture', () => page(`!(${trigger}).disabled`), Boolean);
      const noticeGeometry = `(() => {
        const frame = ${frame};
        const anchor = frame.ownerDocument.querySelector('.repository-restore-anchor--chat');
        return [frame.getBoundingClientRect().top, anchor.getBoundingClientRect().height];
      })()`;
      const closedGeometry = await page(noticeGeometry);
      await page(`(() => {
        const frame = ${frame};
        const parked = frame.ownerDocument.createElement('div');
        parked.style.display = 'none';
        parked.innerHTML = '<iframe class="pi-web-chat__frame" data-codeflare-todo-open></iframe>';
        frame.parentElement.after(parked);
      })()`);
      assert.deepEqual(await page(noticeGeometry), closedGeometry, 'An open Todo in parked Chat must not reserve notice space');
      await page(`(${trigger}).click()`);
      const restoreView = () => page(`(() => {
        const frame = ${frame};
        const panel = (${editor}).shadowRoot.querySelector('[data-ui-context="composer-todo"]');
        if (!panel?.matches(':popover-open')) return null;
        // The actions are reachable before the entrance slide settles.
        if (panel.getAnimations().some(a => a.animationName === 'codeflare-tasks-in' && a.playState !== 'finished')) return null;
        const toolbar = panel.getBoundingClientRect();
        const outer = frame.getBoundingClientRect();
        const notice = frame.ownerDocument.querySelector('.repository-restore-notice').getBoundingClientRect();
        const header = frame.ownerDocument.querySelector('header').getBoundingClientRect();
        const list = panel.lastElementChild;
        const actions = [...panel.querySelectorAll('button')];
        const fits = notice.top >= header.bottom && outer.top + frame.clientTop + toolbar.top >= notice.bottom
          && list.scrollHeight > list.clientHeight && actions.length === 2 && actions.every(action => {
            const box = action.getBoundingClientRect();
            const x = box.left + box.width / 2, y = box.top + box.height / 2;
            return box.height >= 44 && action.contains(panel.getRootNode().elementFromPoint(x, y))
              && frame.ownerDocument.elementFromPoint(outer.left + frame.clientLeft + x, outer.top + frame.clientTop + y) === frame;
          });
        if (!fits) return null;
        const box = list.getBoundingClientRect();
        const host = (${viewport}).getBoundingClientRect();
        return { x: host.left + outer.left + frame.clientLeft + box.left + box.width / 2,
          y: host.top + outer.top + frame.clientTop + box.top + box.height / 2,
          scroll: list.scrollTop, top: outer.top, noticeTop: notice.top, popupTop: toolbar.top };
      })()`);
      const before = await until('Todo fits below the restore notice with both header actions reachable', restoreView, Boolean);
      await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: before.x, y: before.y, deltaX: 0, deltaY: 400 });
      await until('Scrolling moves only the list while both actions remain reachable', restoreView,
        after => after && after.scroll > before.scroll && after.top === before.top
          && after.noticeTop === before.noticeTop && after.popupTop === before.popupTop);
      assert.ok((await page(noticeGeometry))[1] > closedGeometry[1], 'Opening Todo reserves flow space for the notice');
      await page(`(${trigger}).click()`);
      await until('Closing Todo restores pre-open notice geometry',
        () => page(`(${editor}).shadowRoot.querySelector('[data-ui-context="composer-todo"]') ? null : ${noticeGeometry}`),
        geometry => geometry?.length === closedGeometry.length
          && geometry.every((value, i) => Math.abs(value - closedGeometry[i]) <= 1));
      await page(`(${viewport}).remove()`);
    }
  } finally {
    await page(`document.querySelector('#todo-restore-fixture')?.remove()`);
    await send('Emulation.setTouchEmulationEnabled', { enabled: false });
  }
  const goalDraft = '/goal execute open tasks without scope expansion, update tasks and delete completed / accepted ones as you progress';
  await press(workflowButton('Goal'));
  await until('Goal prefill keeps focus and puts the cursor after the command', () => page(`(() => {
    const view = (${workflowEditor})?.view;
    if (!view) return null;
    return { focused: view.hasFocus, draft: view.state.doc.toString(), cursor: view.state.selection.main.head };
  })()`), value => value?.focused && value.draft === goalDraft && value.cursor === goalDraft.length);
  await page(`(${workflowEditor}).replaceText('Keep this draft'); ${workflowButton('Goal')}.click();`);
  assert.equal(await page(`(${workflowEditor}).view.state.doc.toString()`), 'Keep this draft');
  assert.deepEqual(sessionWrites.slice(inputOffset), [], 'Goal prefill never submits a prompt');
  await page(`${workflowButton('Loop')}.click()`);
  await until('Loop runs its native command on the attached conversation', () => workflowCommands.length, length => length === 1);
  assert.deepEqual(workflowCommands[0], { cwd, text: '/loop pause' });
  assert.equal(await page(`${workflowButton('Loop')}.getAttribute('aria-pressed')`), 'true', 'command acknowledgement cannot change state');
  await page(`document.documentElement.dataset.codeflareLoopState = 'paused'; document.documentElement.dataset.codeflareGoalState = 'resumable';`);
  await until('native changes update both controls', () => page(`(() => {
    const loop = ${workflowButton('Loop')}, goal = ${workflowButton('Goal')};
    return !loop.disabled && !goal.disabled && loop.getAttribute('aria-pressed') === 'false';
  })()`), Boolean);
  await page(`${workflowButton('Goal')}.click()`);
  await until('Goal runs its native resume command', () => workflowCommands.length, length => length === 2);
  assert.deepEqual(workflowCommands[1], { cwd, text: '/goal resume' });
  assert.equal(await page(`(${workflowEditor}).view.state.doc.toString()`), 'Keep this draft');
  await page(`document.documentElement.dataset.codeflareGoalState = 'active';`);
  await until('confirmed Goal activation enables the pause action', () => page(`!${workflowButton('Goal')}.disabled
    && ${workflowButton('Goal')}.getAttribute('aria-pressed') === 'true'`), Boolean);
  await page(`${workflowButton('Loop')}.click(); ${workflowButton('Loop')}.click();`);
  await until('Loop can resume without sending duplicate requests', () => workflowCommands.length, length => length >= 3);
  await page(`${workflowButton('Goal')}.click()`);
  await until('Goal runs its native pause command', () => workflowCommands.length, length => length >= 4);
  assert.deepEqual(workflowCommands.slice(2), [{ cwd, text: '/loop resume' }, { cwd, text: '/goal pause' }]);
  await page(`document.documentElement.setAttribute('data-codeflare-workflow-blocked', '');`);
  await until('handoff disables actions without discarding confirmed state', () => page(`
    ${workflowButton('Loop')}?.disabled && ${workflowButton('Goal')}?.disabled
    && ${workflowButton('Goal')}.getAttribute('aria-pressed') === 'true'`), Boolean);
  await page(`${workflowButton('Goal')}.click(); document.documentElement.removeAttribute('data-codeflare-workflow-blocked');`);
  assert.equal(workflowCommands.length, 4);
  rejectWorkflowCommand = true;
  try {
    await until('Goal becomes available when handoff is lifted', () => page(`!${workflowButton('Goal')}.disabled`), Boolean);
    await page(`${workflowButton('Goal')}.click()`);
    await until('a rejected command is announced', () => page(`${workflowButtons}?.querySelector('[role="alert"]')?.textContent`),
      text => text === 'Goal command could not be confirmed.');
    assert.equal(workflowCommands.length, 5);
    assert.equal(await page(`${workflowButton('Goal')}.getAttribute('aria-pressed')`), 'true');
    assert.equal(await page(`(${workflowEditor}).view.state.doc.toString()`), 'Keep this draft');
  } finally { rejectWorkflowCommand = false; }
  const validatorState = () => page(`(() => {
    const button = ${validatorButton};
    return { disabled: button.disabled, pressed: button.getAttribute('aria-pressed'),
      alert: ${workflowButtons}.querySelector('[role="alert"]').textContent,
      accent: getComputedStyle(button).backgroundColor === getComputedStyle(${workflowButton('Goal')}).backgroundColor };
  })()`);
  await until('paused Validator can resume', validatorState, state => !state.disabled && state.pressed === 'false');
  await press(validatorButton);
  await until('Enter requests validation for the attached session', () => workflowCommands.length, length => length >= 6);
  assert.deepEqual(workflowCommands[5], { cwd, text: '/validator resume' });
  await until('command acknowledgement cannot enable validation', validatorState, state => !state.disabled && !state.alert && state.pressed === 'false');
  await page(`document.documentElement.dataset.codeflareValidatorState = 'enabled'`);
  await until('confirmed Validator uses the active Goal accent', validatorState, state => state.pressed === 'true' && state.accent);
  for (const attr of ['data-codeflare-workflow-blocked', 'data-codeflare-conversation-change']) {
    await page(`document.documentElement.setAttribute('${attr}', 'select')`);
    await until('Validator disables during handoff or conversation change', validatorState, state => state.disabled);
    await page(`${validatorButton}.click(); document.documentElement.removeAttribute('${attr}')`);
    await until('current conversation restores Validator', validatorState, state => !state.disabled);
  }
  const validatorDraft = () => page(`(${workflowEditor}).view.state.doc.toString()`);
  assert.equal(await validatorDraft(), 'Keep this draft');
  assert.match(await page(`${validatorButton}.ariaDescription`), /execution graph.*hold.*pause/i);
  await press(validatorButton);
  assert.equal(await page(`(${workflowEditor}).view.hasFocus`), true);
  assert.equal(await validatorDraft(), 'Keep this draft\nShow execution graph.');
  assert.equal((await validatorState()).pressed, 'true');
  await page(`(${workflowEditor}).replaceText(''); ${validatorButton}.click()`);
  assert.equal(await validatorDraft(), 'Show execution graph.');
  await page(`(${workflowEditor}).replaceText('Keep this draft')`);
  const pointer = type => page(`${validatorButton}.dispatchEvent(new PointerEvent('${type}',
    { pointerId: 7, isPrimary: true, button: 0, bubbles: true }))`);
  await pointer('pointerdown');
  await pointer('pointercancel');
  await pointer('pointerup');
  await pointer('pointerdown');
  await page(`document.documentElement.setAttribute('data-codeflare-workflow-blocked', 'select')`);
  await until('handoff interrupts a Validator hold', validatorState, state => state.disabled);
  await page(`document.documentElement.removeAttribute('data-codeflare-workflow-blocked')`);
  await until('Validator restored after interrupted hold', validatorState, state => !state.disabled);
  await pointer('pointerup');
  const clickAfterHold = () => page(`${validatorButton}.dispatchEvent(new MouseEvent('click', { detail: 1, bubbles: true }))`);
  await clickAfterHold();
  await pointer('pointerdown');
  await pointer('pointermove'); // Default coordinates (0, 0) are outside the button.
  await pointer('pointerup');
  await clickAfterHold();
  assert.equal(await validatorDraft(), 'Keep this draft');
  assert.equal(workflowCommands.length, 6);
  const validatorPoint = () => until('Validator center receives input', () => page(`(() => {
    const button = ${validatorButton};
    const box = button.getBoundingClientRect();
    const x = box.left + box.width / 2, y = box.top + box.height / 2;
    return !button.disabled && button.contains(button.getRootNode().elementFromPoint(x, y)) ? { x, y } : null;
  })()`), Boolean);
  const startPoint = await validatorPoint();
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...startPoint, button: 'left', buttons: 1, clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 2, y: 2, buttons: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 2, y: 2, button: 'left', clickCount: 1 });
  await delay(700);
  const rightClick = await validatorPoint();
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...rightClick, button: 'right', buttons: 2, clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...rightClick, button: 'right', clickCount: 1 });
  await afterRender();
  assert.equal(workflowCommands.length, 6, 'right-click cannot finish an abandoned left press');
  assert.equal(await validatorDraft(), 'Keep this draft');
  rejectWorkflowCommand = true;
  try {
    await pointer('pointerdown');
    await delay(700);
    await pointer('pointerup');
    await clickAfterHold();
    await until('failed hold announced without changing the confirmed state', validatorState,
      state => !state.disabled && state.pressed === 'true' && /Validator/.test(state.alert));
    assert.deepEqual(workflowCommands.slice(6), [{ cwd, text: '/validator pause' }]);
    assert.equal(await validatorDraft(), 'Keep this draft');
  } finally { rejectWorkflowCommand = false; }
  await send('Emulation.setDeviceMetricsOverride', { width: 360, height: 780, deviceScaleFactor: 1, mobile: false });
  await send('Emulation.setTouchEmulationEnabled', { enabled: true });
  try {
    await afterRender();
    await page(`(() => {
      const button = ${validatorButton};
      window.validatorTrace = [];
      for (const type of ['pointerdown', 'pointerup', 'pointercancel', 'contextmenu', 'click']) {
        button.addEventListener(type, event => window.validatorTrace.push([type, event.button, Math.round(event.timeStamp)]));
      }
    })()`);
    await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [await validatorPoint()] });
    await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await until('active Validator tap only drafts a graph request', validatorDraft,
      draft => draft === 'Keep this draft\nShow execution graph.');
    assert.equal(workflowCommands.length, 7);
    await page(`(${workflowEditor}).replaceText('Keep this draft')`);
    await afterRender();
    await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [await validatorPoint()] });
    await delay(700);
    assert.match(await page(`document.querySelector('[role="tooltip"].codeflare-workflow-tip')?.textContent`), /execution graph/i);
    await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await afterRender();
    assert.equal(workflowCommands.length, 7);
    assert.equal(await validatorDraft(), 'Keep this draft');
    await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [await validatorPoint()] });
    await until('deliberate hold arms pause', () => page(`document.querySelector('.codeflare-workflow-tip')?.textContent`), text => /release to pause/i.test(text));
    await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await until('touch hold sends one pause and keeps the confirmed state until the report arrives', async () => ({
      ...await validatorState(), events: await page('window.validatorTrace'), commands: workflowCommands.length,
    }),
      state => workflowCommands.length >= 8 && !state.disabled && !state.alert && state.pressed === 'true');
    assert.deepEqual(workflowCommands.slice(7), [{ cwd, text: '/validator pause' }]);
    await page(`document.documentElement.dataset.codeflareValidatorState = 'paused'`);
    await until('native pause is reflected without changing the draft', validatorState, state => state.pressed === 'false');
    assert.equal(await page(`(${workflowEditor}).view.state.doc.toString()`), 'Keep this draft');
  } finally {
    await send('Emulation.setTouchEmulationEnabled', { enabled: false });
    await send('Emulation.clearDeviceMetricsOverride');
  }
  assert.deepEqual(sessionWrites.slice(inputOffset), [], 'Validator never submits a graph prompt');
  await page(`delete document.documentElement.dataset.codeflareValidatorState`);
  await page(`(${workflowEditor}).replaceText(''); delete document.documentElement.dataset.codeflareLoopState; delete document.documentElement.dataset.codeflareGoalState;`);
  await until('state loss disables Validator, Loop and Goal', () => page(`${validatorButton}?.disabled && ${workflowButton('Loop')}?.disabled && ${workflowButton('Goal')}?.disabled`), Boolean);

  async function click(selector) {
    const point = await until(`visible stock control ${selector}`, () => page(`(() => {
      const list = ${list};
      const control = list?.querySelector(${JSON.stringify(selector)});
      if (!control?.checkVisibility({ visibilityProperty: true })) return null;
      control.scrollIntoView({ block: 'nearest', behavior: 'instant' });
      const rect = control.getBoundingClientRect();
      const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
      return control.contains(list.elementFromPoint(x, y)) ? { x, y } : null;
    })()`), Boolean);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
    await afterRender();
    assert.equal(await page(`(() => {
      const list = ${list};
      return !!list?.querySelector(${JSON.stringify(selector)})?.contains(list.elementFromPoint(${point.x}, ${point.y}));
    })()`), true, `stock control must remain hit-testable after hover: ${selector}`);
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1, ...point });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', buttons: 0, clickCount: 1, ...point });
  }
  const expected = [];
  async function verifyIntent(label, body, status = 202) {
    expected.push({ body, status });
    await until(label, () => requests[expected.length - 1]?.status, status => status !== undefined);
    await afterRender();
    assert.deepEqual(requests.map(({ request, status }) => ({ ...request, postData: request.postData && JSON.parse(request.postData), status })),
      expected.map(({ body: postData, status }) => ({ method: 'POST', url: `${origin}${attachment}_intent`, postData, contentType: 'application/json', status })), label);
    const current = await state();
    assert.deepEqual({ url: current.url, selected: current.selected, row: current.current, ids: current.ids, pending: current.pending },
      { url: app(bound), selected: bound, row: bound, ids, pending: false }, `${label} must leave takeover to the parent attachment`);
  }

  progress.step = 'conversation navigation and responsive panels';
  await until('Vibe session list offers only conversation navigation and New session', () => page(`(() => {
    const list = ${list};
    const start = list?.querySelector('${plus}');
    if (!start?.checkVisibility() || !list.querySelector('[aria-current="true"][data-session-id]')?.checkVisibility()) return false;
    const actions = start.parentElement;
    const overflow = [...list.querySelectorAll('.action-menu-toggle')];
    return actions.querySelector('.cleanup-entry') !== null && overflow.length > 0
      && [...actions.children].filter(control => control.checkVisibility()).every(control => control === start)
      && overflow.every(control => !control.checkVisibility());
  })()`), Boolean);

  unchangedIntent = true;
  await click(`${row(savedPointer)} > .action-main`);
  await verifyIntent('unchanged selection', { generation, cwd, action: 'select', id: savedPointer }, 204);
  await until('unchanged selection clears the input guard', () => page(`!document.documentElement.hasAttribute('data-codeflare-conversation-change')`), Boolean);
  await click(plus);
  await verifyIntent('trusted pointer on stock +', { generation, cwd, action: 'new' });
  const navigationRoot = `document.querySelector('pi-web-app')?.shadowRoot?.querySelector('app-navigation-panel')?.shadowRoot`;
  const sidebarStatus = () => page(`(() => {
    const bar = ${navigationRoot}?.querySelector('.codeflare-conversation-status');
    return bar?.checkVisibility() ? bar.textContent : undefined;
  })()`);
  await until('the sidebar announces creation', sidebarStatus, text => text === 'Creating conversation…');
  await until('the main status bar shows current-year copyright', () => page(`(() => {
    const status = document.querySelector('pi-web-app')?.shadowRoot?.querySelector('status-bar[slot="status"]');
    return status?.shadowRoot?.querySelector('.codeflare-copyright')?.textContent === '© ' + new Date().getFullYear() + ' Coreflare Inc.';
  })()`), Boolean);
  assert.equal(await page(`(() => {
    const main = document.querySelector('pi-web-app').shadowRoot.querySelector('status-bar[slot="status"]').shadowRoot;
    const sidebar = ${navigationRoot}.querySelector('.codeflare-conversation-status');
    const bar = main.querySelector('.bar');
    return getComputedStyle(sidebar).fontSize === '14px'
      && ['minHeight', 'padding', 'borderTop', 'backgroundColor'].every(key => getComputedStyle(sidebar)[key] === getComputedStyle(bar)[key])
      && main.querySelector('.codeflare-copyright').getBoundingClientRect().left < main.querySelector('.context').getBoundingClientRect().left;
  })()`), true, 'the visible sidebar footer matches the main bar');
  const matchingStatusTypography = () => page(`(() => {
    const bar = document.querySelector('pi-web-app')?.shadowRoot?.querySelector('status-bar[slot="status"]')?.shadowRoot?.querySelector('.bar');
    const copyright = bar?.querySelector('.codeflare-copyright');
    const context = bar?.querySelector('.context');
    if (!copyright || !context) return false;
    const caption = getComputedStyle(copyright);
    const readout = getComputedStyle(context);
    return caption.fontFamily.includes('JetBrains Mono') && caption.fontFamily === readout.fontFamily
      && caption.fontSize === readout.fontSize && [...document.fonts].some(face => face.family.includes('JetBrains Mono') && face.status === 'loaded');
  })()`);
  await until('copyright typography matches the context readout', matchingStatusTypography, Boolean);
  await until('footer hides cumulative token totals but still shows context usage', () => page(`(() => {
    const bar = document.querySelector('pi-web-app')?.shadowRoot?.querySelector('status-bar[slot="status"]')?.shadowRoot?.querySelector('.bar');
    const totals = [...(bar?.querySelectorAll('span') ?? [])].filter(span => /^[↑↓]/.test(span.textContent.trim()));
    const context = bar?.querySelector('.context');
    return totals.length === 2 && totals.every(span => !span.checkVisibility())
      && context?.checkVisibility() && context.textContent.includes('%');
  })()`), Boolean);
  const { identifier } = await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    const RealDate = Date;
    const year = new RealDate().getFullYear();
    const cutover = new RealDate(year + 1, 0, 1).getTime();
    let now = cutover - 1234;
    window.Date = class extends RealDate {
      constructor(...args) { super(...(args.length ? args : [now])); }
      static now() { return now; }
    };
    const realTimeout = window.setTimeout.bind(window);
    window.setTimeout = (callback, ms, ...args) => ms !== 1234 ? realTimeout(callback, ms, ...args)
      : realTimeout(() => { now = cutover; callback(...args); }, 150);
  })()` });
  try {
    await reload();
    await until('copyright rolls over on the visible page without a visibility event', () => page(`(() => {
      const status = document.querySelector('pi-web-app')?.shadowRoot?.querySelector('status-bar[slot="status"]');
      return status?.shadowRoot?.querySelector('.codeflare-copyright')?.textContent;
    })()`), text => text === '© ' + (new Date().getFullYear() + 1) + ' Coreflare Inc.');
  } finally { await send('Page.removeScriptToEvaluateOnNewDocument', { identifier }); }
  await reload();
  // Observe the single trusted gesture if it never reaches the intent endpoint.
  await page(`(() => {
    window.fixtureHistoryGesture = [];
    for (const type of ['pointerdown', 'pointerup', 'pointercancel', 'click']) {
      window.addEventListener(type, event => {
        const target = event.composedPath()[0];
        window.fixtureHistoryGesture.push({ type, trusted: event.isTrusted, time: event.timeStamp,
          target: target?.localName, row: target?.closest?.('[data-session-id]')?.dataset.sessionId,
          x: event.clientX, y: event.clientY });
      }, { capture: true, once: true });
    }
  })()`);
  // Click the row body, not the bounding box containing the stock menu control.
  await click(`${row(savedPointer)} > .action-main`);
  try {
    await verifyIntent('trusted pointer on stock history', { generation, cwd, action: 'select', id: savedPointer });
    await until('the sidebar announces opening', sidebarStatus, text => text === 'Opening conversation…');
  } catch (error) {
    const gesture = await page('window.fixtureHistoryGesture');
    throw new Error(`${error.message}; historyGesture=${JSON.stringify(gesture)}`, { cause: error });
  }
  await reload();
  assert.equal(await page(`(() => {
    const list = ${list};
    const control = list?.querySelector(${JSON.stringify(row(savedKeyboard))});
    control?.focus();
    return !!control && list.activeElement === control;
  })()`), true, 'eligible history row must accept focus');
  await send('Input.dispatchKeyEvent', { type: 'keyDown', ...enter });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', ...enter });
  await verifyIntent('trusted Enter on stock history', { generation, cwd, action: 'select', id: savedKeyboard });

  const noticeSelector = "document.querySelector('pi-web-app')?.shadowRoot?.querySelector('conversation-sync-notice')";
  // Drive the real pinned notice through its two warning states without a live upstream.
  const setNoticeState = value => until(`set mounted notice to ${value}`, () => page(`(() => {
    const element = ${noticeSelector};
    if (!element) return false;
    element.state = ${JSON.stringify(value)};
    return true;
  })()`), Boolean);
  await setNoticeState('stale');
  const notice = () => page(`(() => {
    const warning = ${noticeSelector}?.shadowRoot?.querySelector('[role="status"]');
    return { loadedAt: performance.timeOrigin, text: warning?.textContent?.trim(), visible: !!warning?.getClientRects().length };
  })()`);
  await until('stock stale notice rendered but hidden', notice, value => value?.text?.includes('Chat may be out of date.') && !value.visible);
  await setNoticeState('interrupted');
  await until('stock refresh failure remains visible', notice, value => value?.visible && value.text.includes('Could not refresh messages.'));

  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
  const attachmentPanel = `(${workflowEditor}).shadowRoot.querySelector('#attach-source-panel')`;
  const userAgent = await page('navigator.userAgent');
  // Stock Pi Web offers the source popover on Android; desktop opens a file picker.
  await send('Emulation.setUserAgentOverride', { userAgent: userAgent + ' Android' });
  try {
    await page(`(async () => {
      const editor = ${workflowEditor};
      editor.requestUpdate();
      await editor.updateComplete;
    })()`);
    const point = await until('Attachment button is visible and receives pointer input', () => page(`(() => {
      const root = (${workflowEditor}).shadowRoot;
      const button = root.querySelector('[data-composer-action="attach"]');
      if (!button?.checkVisibility() || button.disabled) return null;
      const { left, top, width, height } = button.getBoundingClientRect();
      const x = left + width / 2, y = top + height / 2;
      return button.contains(root.elementFromPoint(x, y)) ? { x, y } : null;
    })()`), Boolean);
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...point });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...point });
    await until('Attachment click opens the sources menu', () => page(`${attachmentPanel}?.matches(':popover-open')`), Boolean);
    assert.deepEqual(await page(`(() => {
      const panel = ${attachmentPanel};
      return ['photos', 'camera', 'files'].map(source => {
        const label = panel.querySelector('[data-composer-action="attach-' + source + '"] .attach-source-label');
        return label?.checkVisibility() ? getComputedStyle(label).fontSize : null;
      });
    })()`), ['14px', '14px', '14px'], 'packaged embedded Attachment Sources label sizes');
  } finally {
    await page(`(${attachmentPanel})?.hidePopover()`);
    await send('Emulation.setUserAgentOverride', { userAgent });
    await page(`(${workflowEditor}).requestUpdate()`);
  }
  await until('copyright typography still matches at narrow width', matchingStatusTypography, Boolean);
  const clippedModel = await page(`(async () => {
    const editor = ${workflowEditor};
    const saved = editor.status;
    try {
      editor.status = { ...saved, model: { provider: 'provider-with-a-very-long-display-name', id: 'model-with-a-readable-tail' } };
      await editor.updateComplete;
      const root = editor.shadowRoot;
      const model = root.querySelector('[data-composer-action="model"]');
      const controls = [${workflowButton('Tasks & Graphs')}, ${validatorButton}, ${workflowButton('Loop')}, ${workflowButton('Goal')}];
      const label = model.querySelector('.model-id');
      const provider = model.querySelector('.model-provider');
      return label.getBoundingClientRect().top === provider.getBoundingClientRect().top
        && getComputedStyle(provider).fontSize === getComputedStyle(model).fontSize
        && model.scrollWidth > model.clientWidth && model.clientWidth > 0
        && getComputedStyle(model).direction === 'rtl' && getComputedStyle(model).textOverflow === 'ellipsis'
        && controls.every(button => button.checkVisibility() && button.getBoundingClientRect().right <= innerWidth);
    } finally { editor.status = saved; }
  })()`);
  assert.equal(clippedModel, true, 'mobile composer clips the leading provider part before clipping a workflow control');
  const appRoot = "document.querySelector('pi-web-app')?.shadowRoot";
  const contextBar = `${appRoot}?.querySelector('app-context-bar')`;
  const picker = `${contextBar}?.shadowRoot?.querySelector('.context-item:last-child button')`;
  await until('stock mobile session picker', () => page(`!!(${picker})`), Boolean);
  // Provide successive stock session summaries to the same rendered header.
  const setSummary = overrides => page(`(async () => {
    const bar = ${contextBar};
    bar.session = { ...bar.session, ...${JSON.stringify(overrides)} };
    await bar.updateComplete;
    const button = ${picker};
    const title = button.querySelector('.context-value');
    button.focus();
    return { title: title.textContent, visible: !!title.getClientRects().length,
      focusable: button === bar.shadowRoot.activeElement, label: button.getAttribute('aria-label') };
  })()`);
  const hidden = await setSummary({ name: null, firstMessage: '(no messages)', messageCount: 0 });
  assert.equal(hidden.title, '(no messages)', 'stock sentinel should still be present in the stock markup');
  assert.equal(hidden.visible, false, 'hide the visible empty-session title');
  assert.ok(hidden.focusable && hidden.label?.includes('(no messages)'), 'keep the stock picker and accessible label');
  const sent = await setSummary({ firstMessage: 'First sent message', messageCount: 1 });
  assert.equal(sent.title, 'First sent message');
  assert.equal(sent.visible, true, 'show the real title once it is available');
  assert.equal((await setSummary({ firstMessage: '(no messages)' })).visible, true, 'keep genuine first-message text matching the sentinel');
  assert.equal((await setSummary({ messageCount: 0 })).visible, false, 'hide the sentinel even when only the summary count changes');
  assert.equal((await setSummary({ name: '(no messages)' })).visible, true, 'keep an authored name matching the sentinel even on an empty transcript');
  assert.equal((await setSummary({ name: null })).visible, false, 'return to the hidden sentinel without removing the picker');
  const openSessions = async () => {
    await press(picker);
    const mobilePlus = `${appRoot}?.querySelector('main.navigation-view .mobile-navigation-panel app-navigation-panel')?.shadowRoot?.querySelector('session-list')?.shadowRoot?.querySelector('${plus}')`;
    await until('mobile Sessions via focused picker', () => page(`({ view: new URL(location.href).searchParams.get('view'), plus: Boolean((${mobilePlus})?.checkVisibility({ visibilityProperty: true })) })`), value => value?.view === 'navigation' && value.plus);
  };
  await openSessions();

  const mobileTabs = `${appRoot}?.querySelector('app-mobile-main-tabs')?.shadowRoot`;
  const hamburger = `${mobileTabs}?.querySelector('.navigation-menu-button')`;
  const files = `${mobileTabs}?.querySelector('[title="Files"]')`;
  const chat = `${mobileTabs}?.querySelector('[title="Chat"]')`;
  const filesId = 'files:workspace.files';
  const filesContent = `${appRoot}?.querySelector('workspace-panel')?.shadowRoot?.querySelector('[data-fixture-files]')`;
  const chatSelected = `(${appRoot}?.querySelector('main')?.classList.contains('chat-view') && new URL(location.href).searchParams.get('view') === 'chat')`;
  await runSeparately('embedded Files image Open', verifyFilesImageOpen);
  async function verifyFilesImageOpen() {
    const imageName = 'launch-rail.png';
    await page(`(async () => {
      const { defineFilesCustomElements } = await import('/pi-web-plugins/files/pi-web-plugin.js');
      defineFilesCustomElements();
      const viewer = document.createElement('pi-web-files-viewer');
      viewer.id = 'fixture-files-image';
      viewer.style.cssText = 'position:fixed;inset:0 auto auto 0;width: min(390px, 100vw);z-index:10000';
      viewer.content = {
        messages: { t: (key, vars) => ({ open: 'Open ↗', openTitle: 'Open in new window', download: 'Download',
          downloadTitle: 'Download ' + vars?.name, metadata: 'image/png · fixture', unsupported: 'Preview unavailable' })[key] ?? key },
        localization: { number: value => String(value), subscribe: () => () => {} },
      };
      viewer.selectedPath = ${JSON.stringify(imageName)};
      viewer.file = { path: viewer.selectedPath, mediaType: 'image', binary: true, mimeType: 'image/png', size: ${previewBytes.length} };
      viewer.previewUrlBuilder = (_project, _workspace, _path, options) => ${JSON.stringify(previewUrl)} + (options?.download ? '&download=1' : '');
      document.body.append(viewer);
      await viewer.updateComplete;
    })()`);
    const viewer = `document.querySelector('#fixture-files-image')`;
    const open = `[...(${viewer}).shadowRoot.querySelectorAll('a,button')].find(control => control.textContent.trim() === 'Open ↗')`;
    const targetIds = new Set((await cdp('Target.getTargets')).targetInfos.map(target => target.targetId));
    let opened;
    try {
      const requestsBeforeOpen = previewDestinations.length;
      await press(open);
      opened = await until('Open creates an image window', async () => (await cdp('Target.getTargets')).targetInfos
        .find(target => target.type === 'page' && !targetIds.has(target.targetId)), Boolean);
      const { sessionId: popupId } = await cdp('Target.attachToTarget', { targetId: opened.targetId, flatten: true });
      await until('Open displays the full image without an opener', async () => {
        const { result } = await cdp('Runtime.evaluate', { returnByValue: true, expression: `(() => {
          const image = document.querySelector('img');
          return window.opener === null && image?.naturalWidth === 6 && image.naturalHeight === 4
            && new URL(image.src).pathname === ${JSON.stringify(previewPath)};
        })()` }, popupId);
        return result.value;
      }, Boolean);
      assert.deepEqual(previewDestinations.slice(requestsBeforeOpen), ['image'], 'Open uses only a scoped image subresource');
      await cdp('Target.closeTarget', { targetId: opened.targetId });
      opened = undefined;
      await cdp('Target.activateTarget', { targetId: target.targetId });
      await page('window.fixtureOpenForImage = window.open; window.open = () => null');
      await press(open);
      await until('When browser window creation is blocked, the original Files view shows the image', () => page(`(() => {
        const dialog = (${viewer}).shadowRoot.querySelector('pi-web-image-gallery-dialog')?.shadowRoot?.querySelector('dialog');
        return dialog?.open && dialog.querySelector('img')?.naturalWidth === 6;
      })()`), Boolean);
      assert.equal(await page(`(${viewer}).shadowRoot.querySelector('a[download="launch-rail.png"]')?.textContent.trim()`), 'Download');
    } finally {
      if (opened) await cdp('Target.closeTarget', { targetId: opened.targetId });
      await page(`(() => {
        if (window.fixtureOpenForImage) { window.open = window.fixtureOpenForImage; delete window.fixtureOpenForImage; }
        (${viewer})?.remove();
      })()`);
    }
  }
  const expectFixedTabs = () => until('Chat and Files are directly available without a menu', () => page(`(() => {
    const button = ${hamburger};
    button?.focus();
    return Boolean((${chat})?.checkVisibility() && (${files})?.checkVisibility()
      && (!button || (!button.checkVisibility() && button.getClientRects().length === 0
        && button.getRootNode().activeElement !== button)));
  })()`), Boolean);
  for (const preferences of [{ pinnedIds: ['chat'], mobileCollapsed: true }, { pinnedIds: [filesId], mobileCollapsed: false }]) {
    const saved = JSON.stringify(preferences);
    await page(`localStorage.setItem('pi-web:navigation-preferences', ${JSON.stringify(saved)})`);
    const { loadedAt } = await state();
    await page(`history.replaceState(null, '', ${JSON.stringify(app(bound))})`);
    await send('Page.reload');
    await until('new mobile document', () => page(`performance.timeOrigin !== ${loadedAt} && Boolean(${picker})`), Boolean);
    await expectFixedTabs();
    await press(files);
    await until('Files opens directly', () => page(`new URL(location.href).searchParams.get('tool') === '${filesId}' && Boolean((${filesContent})?.checkVisibility())`), Boolean);
    await page(`(() => {
      const theme = new CSSStyleSheet();
      theme.replaceSync(${JSON.stringify(palette)});
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, theme];
    })()`);
    const colors = await until('Highlighted TOML renders section, string, and number tokens', () => page(`(() => {
      const renderer = (${filesContent})?.querySelector('pi-web-content-renderer');
      const preview = renderer?.shadowRoot?.querySelector('pi-web-highlighted-code')?.shadowRoot;
      const tokens = ['.hljs-section', '.hljs-string', '.hljs-number'].map(selector => preview?.querySelector(selector));
      if (!tokens.every(token => token?.checkVisibility())) return null;
      return [getComputedStyle(preview.querySelector('code')).color, ...tokens.map(token => getComputedStyle(token).color)];
    })()`), Boolean);
    assert.equal(new Set(colors).size, 4, 'Graphite must distinguish highlighted TOML sections, strings, numbers, and plain text');
    await expectFixedTabs();
    await openSessions();
    await expectFixedTabs();
    await press(chat);
    await until('Chat opens directly from Sessions', () => page(chatSelected), Boolean);
    assert.equal(await page(`localStorage.getItem('pi-web:navigation-preferences')`), saved);
  }
  const eventsToggle = `${mobileTabs}?.querySelector('button[aria-label="Events"]')`;
  async function verifyEventsSeparator(label, pressed, { withoutFilesChevron = false } = {}) {
    const sample = await until(label + ': separator capture is ready', () => page(`(() => {
      const button = ${eventsToggle}, loop = ${workflowButton('Loop')};
      if (!button?.checkVisibility() || !loop?.checkVisibility()
          || button.getAttribute('aria-pressed') !== ${JSON.stringify(String(pressed))}) return null;
      if (${withoutFilesChevron} && (${mobileTabs})?.querySelector('[data-panel-toggle="workspace"]')?.checkVisibility()) return null;
      const rect = button.getBoundingClientRect();
      if (rect.left < 1 || rect.top < 0 || rect.bottom > innerHeight || rect.right > innerWidth) return null;
      return { x: Math.round(rect.left + scrollX) - 1, y: Math.round(rect.top + scrollY) + 8,
        color: getComputedStyle(loop).borderLeftColor };
    })()`), Boolean);
    const { data } = await send('Page.captureScreenshot', { format: 'png',
      clip: { x: sample.x, y: sample.y, width: 3, height: 2, scale: 1 } });
    const matches = await page(`(async () => {
      const image = new Image();
      image.src = 'data:image/png;base64,${data}';
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = 3;
      canvas.height = 2;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(image, 0, 0);
      const pixel = x => [...ctx.getImageData(x, 0, 1, 2).data].join(',');
      const [outside, edge, inside] = [0, 1, 2].map(pixel);
      ctx.fillStyle = ${JSON.stringify(sample.color)};
      ctx.fillRect(0, 0, 1, 2);
      return edge === pixel(0) && edge !== outside && edge !== inside;
    })()`);
    assert.equal(matches, true, label + ': the left edge must paint a one-pixel divider matching Loop');
  }
  await verifyEventsSeparator('Phone Events off', false, { withoutFilesChevron: true });
  await press(eventsToggle);
  await verifyEventsSeparator('Phone Events on', true, { withoutFilesChevron: true });
  await press(eventsToggle);
  await until('Phone Events returns to off', () => page(`(${eventsToggle})?.getAttribute('aria-pressed') === 'false'`), Boolean);
  await send('Emulation.setDeviceMetricsOverride', { width: 1081, height: 844, deviceScaleFactor: 1, mobile: false });
  await until('no desktop navigation hamburger', () => page(`(() => {
    const root = ${appRoot};
    if (!root?.querySelector('main.chat-view') || root.querySelector('app-context-bar')) return false;
    return Array.from(root.querySelectorAll('app-mobile-main-tabs, workspace-panel'), host => host.shadowRoot)
      .flatMap(shadow => Array.from(shadow?.querySelectorAll('[data-navigation-trigger]') ?? []))
      .every(button => !button.checkVisibility() && button.getClientRects().length === 0);
  })()`), Boolean);
  await expectFixedTabs();

  // The iframe has 1198px of content width on a 1440px Vibe workspace.
  await send('Emulation.setDeviceMetricsOverride', { width: 1198, height: 650, deviceScaleFactor: 1, mobile: false });
  const workspacePanel = `${appRoot}?.querySelector('workspace-panel')`;
  const split = () => page(`(() => {
    const main = ${appRoot}?.querySelector('main.chat-view');
    const files = ${filesContent};
    const panel = ${workspacePanel};
    return Boolean(main?.querySelector('conversation-layout')?.checkVisibility() && files?.checkVisibility() && panel?.checkVisibility()
      && main.getBoundingClientRect().right <= panel.getBoundingClientRect().left);
  })()`);
  const collapseFiles = `${workspacePanel}?.shadowRoot?.querySelector('[data-panel-toggle="workspace"][aria-expanded="true"]')`;
  const expandFiles = `${mobileTabs}?.querySelector('[data-panel-toggle="workspace"][aria-expanded="false"]')`;
  const closed = () => page(`(() => {
    const main = ${appRoot}?.querySelector('main.chat-view');
    return Boolean(main?.checkVisibility() && !(${workspacePanel})?.checkVisibility() && (${expandFiles})?.checkVisibility());
  })()`);
  await until('stock honors the closed Files pane preference in Vibe', closed, Boolean);
  await page(`(${mobileTabs}).querySelector('button[aria-label="Events"]').focus()`);
  await send('Emulation.setDeviceMetricsOverride', { width: 900, height: 650, deviceScaleFactor: 1, mobile: false });
  await until('Events keeps focus across responsive removal of the Files chevron', () => page(`(() => {
    const tabs = ${mobileTabs};
    const button = tabs?.querySelector('button[aria-label="Events"]');
    return button?.checkVisibility() && !(${expandFiles}) && tabs.activeElement === button;
  })()`), Boolean);
  await send('Emulation.setDeviceMetricsOverride', { width: 1198, height: 650, deviceScaleFactor: 1, mobile: false });
  await until('Files chevron returns when desktop width is restored', closed, Boolean);
  await verifyVibeEventsToggle();
  async function verifyVibeEventsToggle() {
    const eventGroup = `${appRoot}?.querySelector('chat-view')?.shadowRoot?.querySelector('details.event-group')`;
    const setupEvents = await page(`(async () => {
      const view = ${appRoot}?.querySelector('chat-view');
      const saved = view.messages;
      view.messages = [{ role: 'assistant', parts: [{ type: 'toolCall', toolName: 'read', summary: 'Header fixture' },
        { type: 'text', text: 'Reply after the event' }] }];
      await view.updateComplete;
      return saved;
    })()`);
    try {
      await until('Events are hidden by default and the toggle precedes the Files chevron', () => page(`(() => {
        const button = ${eventsToggle}, chevron = ${expandFiles}, group = ${eventGroup};
        return button?.checkVisibility() && !button.disabled && button.getAttribute('aria-pressed') === 'false'
          && chevron && group && !group.checkVisibility()
          && Math.abs(button.getBoundingClientRect().right - chevron.getBoundingClientRect().left) <= 1;
      })()`), Boolean);
      await checkHelp(eventsToggle, true);
      assert.equal(await page(`(${eventsToggle}).ariaDescription`), 'Show events');
      await verifyEventsSeparator('Desktop Events off', false);
      await verifyLoopWait();
      await press(eventsToggle);
      await until('Events toggle reveals existing event groups and shows its active style', () => page(`(() => {
        const button = ${eventsToggle}, group = ${eventGroup};
        return button?.getAttribute('aria-pressed') === 'true' && group?.checkVisibility()
          && getComputedStyle(button).backgroundColor !== 'rgba(0, 0, 0, 0)';
      })()`), Boolean);
      await checkHelp(eventsToggle, true);
      assert.equal(await page(`(${eventsToggle}).ariaDescription`), 'Hide events');
      await verifyEventsSeparator('Desktop Events on', true);
      assert.deepEqual(await page(`(async () => {
        const view = ${appRoot}.querySelector('chat-view');
        const labels = [];
        for (const source of ['compaction', 'branch_summary']) {
          view.messages = [{ role: 'system', source, parts: [{ type: 'text', text: 'History fixture' }] }];
          await view.updateComplete;
          const group = view.shadowRoot.querySelector('details.event-group');
          labels.push(group.open ? null : group.querySelector('summary > span:last-child').textContent.trim());
        }
        return labels;
      })()`), ['1 history compaction summary', '1 branch summary']);
      await page(`(async () => {
        const view = ${appRoot}.querySelector('chat-view');
        view.messages = [
          { role: 'assistant', parts: [{ type: 'text', codeflareQuestionnaire: true, text: 'Questionnaire: Blue' }] },
          { role: 'system', parts: [{ type: 'text', text: 'Hidden system row' }] },
          { role: 'assistant', parts: [{ type: 'toolCall', toolName: 'read', summary: 'Header fixture' }] },
          { role: 'user', parts: [{ type: 'text', text: 'Follow-up prompt' }] },
        ];
        await view.updateComplete;
      })()`);
      await until('Events are visible before hiding them', () => page(`(${eventGroup})?.checkVisibility()`), Boolean);
      await press(eventsToggle);
      await until('Turning Events off leaves a divider-free 3px gap after a saved questionnaire', () => page(`(() => {
        const root = ${appRoot}.querySelector('chat-view').shadowRoot;
        const saved = root.querySelector('formatted-text.codeflare-questionnaire')?.closest('article');
        const prompt = root.querySelector('article[data-speaker="user"]');
        if (!saved?.checkVisibility() || !prompt?.checkVisibility()) return false;
        const between = [];
        let row = saved.nextElementSibling;
        for (; row && row !== prompt; row = row.nextElementSibling) between.push(row);
        return row === prompt && between.some(row => row.matches('article.msg.system'))
          && between.some(row => row.matches('details.event-group')) && between.every(row => !row.checkVisibility())
          && getComputedStyle(saved).borderBlockEndWidth === '0px' && getComputedStyle(prompt).borderBlockStartWidth === '0px'
          && Math.abs(prompt.getBoundingClientRect().top - saved.getBoundingClientRect().bottom - 3) <= 0.1;
      })()`), Boolean);
      await runSeparately('Vibe history menus', verifyVibeHistoryMenus);
      const markdown = 'Example:\n\n~~~\nconst width = 42;\n~~~';
      await page(`(() => {
        const chat = ${appRoot}.querySelector('chat-view');
        chat.messages = [{ role: 'assistant', entryId: 'branding-code', parts: [{ type: 'text', text: ${JSON.stringify(markdown)} }] }];
      })()`);
      await until('Chat code retains its font beside branded prose', () => page(`(() => {
        const chat = ${appRoot}.querySelector('chat-view');
        const reply = chat.shadowRoot.querySelector('article[data-speaker="assistant"] formatted-text')?.shadowRoot;
        const code = reply?.querySelector('pre code');
        if (!code?.checkVisibility()) return false;
        (${verifyFixedWidthCode.toString()})(reply.querySelector('.enhanced-content p'), code);
        return true;
      })()`), Boolean);
    } finally {
      await page(`(${appRoot}).querySelector('chat-view').messages = ${JSON.stringify(setupEvents)}`);
    }
  }
  async function verifyLoopWait() {
    // REQ-AGENT-325: a tool-only turn can terminate without any assistant text.
    const reason = 'Run /reload and reply <ready>.';
    const resultText = `The loop is stopped until a person replies or the work you named wakes you; the human sees: ${reason}. Do not look for other work in the meantime.`;
    await page(`(async () => {
      const view = ${appRoot}.querySelector('chat-view');
      const layout = ${activityRoot}.host;
      window.beforeLoopWait = { messages: view.messages, status: layout.status, activity: layout.activity };
      layout.status = { ...layout.status, isStreaming: true };
      layout.activity = { phase: 'idle' };
      view.messages = [{ role: 'assistant', parts: [{ type: 'thinking', text: 'No visible reply' }] }];
      await Promise.all([layout.updateComplete, view.updateComplete]);
    })()`);
    try {
      await page(`document.documentElement.dataset.codeflareAgents = '1 agent running · 2 queued'`);
      await until('silent streaming shows both activities with Events hidden', () => page(`(() => {
        const dock = ${activityRoot}.querySelector('.activity-dock');
        const foreground = dock?.querySelector('.activity-text:not(.codeflare-agent-count)');
        const count = dock?.querySelector('.codeflare-agent-count');
        return foreground?.checkVisibility() && foreground.clientWidth > 0 && !!foreground.textContent.trim()
          && count?.checkVisibility() && count.textContent === '1 agent running · 2 queued' && !(${eventsToggle}).matches('[aria-pressed="true"]');
      })()`), Boolean);
      await afterRender();
      assert.equal(await agentBadge(), null, 'background counts cannot replace the silent foreground badge');
      await page(`(async () => {
        const view = ${appRoot}.querySelector('chat-view');
        const layout = ${activityRoot}.host;
        layout.status = { isStreaming: false, pendingMessageCount: 0 };
        view.messages = [...view.messages, { role: 'tool', parts: [{ type: 'toolExecution', toolName: 'todo_loop_block',
          toolCallId: 'wait', status: 'success', resultText: ${JSON.stringify(resultText)} }] }];
        await Promise.all([layout.updateComplete, view.updateComplete]);
      })()`);
      await until('background counts return above the composer when silent streaming ends', () => page(`(() => {
        const badge = ${activityRoot}.querySelector('.codeflare-agents');
        const box = badge?.getBoundingClientRect();
        const composer = (${workflowEditor}).getBoundingClientRect();
        return badge?.checkVisibility() && badge.textContent === '1 agent running · 2 queued'
          && badge.closest('[aria-live="polite"]') && box.top < composer.top && box.bottom < composer.bottom;
      })()`), Boolean);
      await page(`delete document.documentElement.dataset.codeflareAgents`);
      await until('idle Vibe shows the literal wait reason, not a spinner or a hidden event', () => page(`(() => {
        const root = ${appRoot}.querySelector('chat-view').shadowRoot;
        const wait = [...root.querySelectorAll('pi-web-transcript-renderer')]
          .map(host => host.shadowRoot?.querySelector('[role="status"]')).find(node => node?.checkVisibility());
        const body = wait?.shadowRoot?.querySelector('.enhanced-content');
        return body?.innerText.trim() === ${JSON.stringify(reason)} && !body.querySelector('ready')
          && !wait.getRootNode().querySelector('summary')?.checkVisibility()
          && !root.querySelector('tool-execution-view')?.checkVisibility()
          && !${activityRoot}.querySelector('.activity-dock') && !root.querySelector('details.event-group')?.checkVisibility();
      })()`), Boolean);
      await page(`(async () => {
        const view = ${appRoot}.querySelector('chat-view');
        const text = (role, text) => ({ role, parts: [{ type: 'text', text }] });
        view.messages = [text('assistant', 'A previous reply.'), text('user', 'Check this.'),
          ...view.messages, text('user', 'Continue.')];
        await view.updateComplete;
      })()`);
      await until('replayed wait matches the agent edge, text and speaker gaps without a tool view switch', () => page(`(() => {
        const root = ${appRoot}.querySelector('chat-view').shadowRoot;
        const reply = root.querySelector('article[data-speaker="assistant"]');
        const prose = reply?.querySelector('formatted-text')?.shadowRoot?.querySelector('.enhanced-content p');
        const [before, after] = root.querySelectorAll('article[data-speaker="user"]');
        const renderer = root.querySelector('article.tool-execution-shell > pi-web-transcript-renderer');
        const wait = renderer?.shadowRoot?.querySelector('[role="status"]');
        if (!prose?.checkVisibility() || !wait?.checkVisibility() || !before || !after
            || [...renderer.shadowRoot.querySelectorAll('button')].some(button => button.checkVisibility())) return false;
        const same = (a, b, properties) => properties.every(key => getComputedStyle(a)[key] === getComputedStyle(b)[key]);
        const bounds = node => node.getBoundingClientRect();
        const near = (a, b) => Math.abs(a - b) < 1;
        const style = getComputedStyle(wait);
        return same(wait, reply, ['borderLeft', 'backgroundColor', 'borderRadius'])
          && style.borderLeftWidth === '2px'
          && same(wait, prose, ['fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'color', 'textAlign'])
          && near(bounds(wait).width, bounds(reply).width)
          && near(bounds(wait).left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft), bounds(prose).left)
          && near(parseFloat(style.paddingTop), bounds(prose).top - bounds(reply).top)
          && near(parseFloat(style.paddingBottom), bounds(reply).bottom - bounds(prose).bottom)
          && near(bounds(wait).top - bounds(before).bottom, 8) && near(bounds(after).top - bounds(wait).bottom, 8);
      })()`), Boolean);
      const assistantEdge = await page(`getComputedStyle(${appRoot}.querySelector('chat-view').shadowRoot
        .querySelector('article[data-speaker="assistant"]')).borderLeftColor`);
      await page(`(async () => {
        const view = ${appRoot}.querySelector('chat-view');
        const wait = view.messages.find(message => message.role === 'tool');
        view.messages = [structuredClone(wait), { role: 'tool', parts: [{ type: 'toolExecution', toolName: 'subagent',
          toolCallId: 'wait-maintenance', status: 'success', resultText: 'Routine work finished' }] }];
        await view.updateComplete;
      })()`);
      await until('restored Loop wait survives maintenance exactly once without tool instructions', () => page(`(() => {
        const root = ${appRoot}.querySelector('chat-view').shadowRoot;
        const visible = [...root.querySelectorAll('pi-web-transcript-renderer')]
          .map(host => host.shadowRoot?.querySelector('[role="status"]')).filter(node => node?.checkVisibility());
        const body = visible[0]?.shadowRoot?.querySelector('.enhanced-content');
        return visible.length === 1 && body?.innerText.trim() === ${JSON.stringify(reason)}
          && !root.querySelector('details.event-group')?.checkVisibility();
      })()`), Boolean);
      const verifyOutcomeOnly = async label => {
        await press(eventsToggle);
        await until(label + ' has no extra disclosure alongside ordinary Events', () => page(`(() => {
          const root = ${appRoot}.querySelector('chat-view').shadowRoot;
          const groups = [...root.querySelectorAll('details.event-group')].filter(group => group.checkVisibility());
          const result = root.querySelector('.codeflare-result-renderer');
          return groups.length === 1 && groups[0].querySelector('summary')?.checkVisibility()
            && result?.shadowRoot.querySelector('[role="status"]')?.checkVisibility()
            && !result.shadowRoot.querySelector('summary') && !result.querySelector('tool-execution-view')?.checkVisibility();
        })()`), Boolean);
        await press(eventsToggle);
      };
      await verifyOutcomeOnly('Loop wait');
      // A paused Loop returns a successful tool result, but no confirmed wait.
      await page(`(async () => {
        const view = ${appRoot}.querySelector('chat-view');
        view.messages = [{ role: 'tool', parts: [{ type: 'toolExecution', toolName: 'todo_loop_block',
          toolCallId: 'paused', status: 'success', args: { reason: 'Waiting for explicit approval.' },
          resultText: 'The todo loop is not running in this session, so there is nothing to block.' }] }];
        await view.updateComplete;
      })()`);
      const paused = `${appRoot}.querySelector('chat-view').shadowRoot.querySelector('pi-web-transcript-renderer')`;
      await until('paused Loop leaves no standalone tool card in Chat', () => page(`!!(${paused}) && !(${paused}).checkVisibility()`), Boolean);
      await press(eventsToggle);
      await afterRender();
      assert.equal(await page(`(() => {
        const host = ${paused};
        return !host.checkVisibility() && !host.closest('article').getBoundingClientRect().height
          && !host.shadowRoot.querySelector('summary') && !host.querySelector('tool-execution-view')?.checkVisibility();
      })()`), true, 'A refused Loop wait must not create even a bare Events row or leave a gap');
      await press(eventsToggle);
      for (const [toolName, label] of [['goal_complete', 'Goal complete'], ['goal_blocked', 'Goal blocked']]) {
        // A saved Goal can end with only a tool result. Neither an earlier
        // assistant row nor a later message may be needed to reveal it.
        const detail = toolName === 'goal_complete'
          ? 'Checked <checkout>.\n' + 'Verified a separate route.\n'.repeat(50) + 'Last finding: invalid scope.'
          : 'Confirm the <checkout> before retrying.';
        const terminal = { role: 'tool', parts: [{ type: 'toolExecution', toolName, toolCallId: toolName,
          status: 'success', resultText: `${label}: ${detail}` }] };
        const visibleOutcome = () => page(`(() => {
          const root = ${appRoot}.querySelector('chat-view').shadowRoot;
          const outcomes = [...root.querySelectorAll('pi-web-transcript-renderer')]
            .map(host => host.shadowRoot?.querySelector('[role="status"]')).filter(node => node?.checkVisibility());
          const outcome = outcomes[0];
          const body = outcome?.shadowRoot?.querySelector('.enhanced-content');
          if (outcomes.length !== 1 || body?.innerText.trim() !== ${JSON.stringify(`${label} · ${detail}`)}
            || body.querySelector('checkout')) return false;
          const renderer = outcome.getRootNode();
          const edge = getComputedStyle(outcome);
          return edge.borderLeftWidth === '2px' && edge.borderLeftColor === ${JSON.stringify(assistantEdge)}
            && ![...renderer.querySelectorAll('button')].some(button => button.checkVisibility())
            && !root.querySelector('details.event-group')?.checkVisibility();
        })()`);
        await page(`(${appRoot}).querySelector('chat-view').messages = [${JSON.stringify(terminal)}]`);
        await until(label + ' shows the full answer without a subsequent reply', visibleOutcome, Boolean);
        await page(`(${appRoot}).querySelector('chat-view').messages = [${JSON.stringify(terminal)},
          { role: 'tool', parts: [{ type: 'toolExecution', toolName: 'subagent', toolCallId: 'maintenance',
            status: 'success', resultText: 'Routine maintenance finished' }] }]`);
        await afterRender();
        await until(label + ' survives restored history and maintenance', visibleOutcome, Boolean);
        await verifyOutcomeOnly(label);
      }
      await verifyWorkflowLinks();
    } finally {
      await page(`(async () => {
        const view = ${appRoot}.querySelector('chat-view');
        const layout = ${activityRoot}.host;
        const { messages, status, activity } = window.beforeLoopWait;
        delete window.beforeLoopWait;
        delete document.documentElement.dataset.codeflareAgents;
        view.messages = messages;
        layout.status = status;
        layout.activity = activity;
        await Promise.all([layout.updateComplete, view.updateComplete]);
      })()`);
    }
  }
  async function verifyWorkflowLinks() {
    const urls = ['52426894218', '52426894177'].map(id => `https://github.com/nikolanovoselec/codeflare/actions/runs/${id}`);
    const links = `[Integration](${urls[0]}) and [Enterprise Integration](${urls[1]}) are deploying.`;
    const unsafe = ` [unsafe](javascript:void%200) <img src=x> ![remote](${workflowImageUrl})`;
    const rows = [
      ['todo_loop_block', `The loop is stopped until a person replies or the work you named wakes you; the human sees: Waiting for deployment verification: ${links}. Do not look for other work in the meantime.`],
      ['goal_complete', `Goal complete: ${links}${unsafe}`],
      ['goal_blocked', `Goal blocked: ${links}${unsafe}`],
    ].map(([toolName, resultText]) => ({ role: 'tool', parts: [{ type: 'toolExecution', toolName, toolCallId: toolName, status: 'success', resultText }] }));
    const chat = `${appRoot}.querySelector('chat-view')`;
    for (const width of [390, 1198]) {
      await send('Emulation.setDeviceMetricsOverride', { width, height: 650, deviceScaleFactor: 1, mobile: false });
      await afterRender();
      const messages = width === 390 ? rows : rows.map((row, index) => ({ ...row, entryId: 'saved-workflow-' + index }));
      await page(`(${chat}).messages = ${JSON.stringify(messages)}`);
      const statuses = `[...(${chat}).shadowRoot.querySelectorAll('pi-web-transcript-renderer')]
        .map(host => host.shadowRoot?.querySelector('[role="status"]')).filter(node => node?.checkVisibility())`;
      await until(width + 'px: live and restored workflow links use safe Chat destinations', () => page(`(() => {
        const outcomes = ${statuses};
        const urls = ${JSON.stringify(urls)};
        return innerWidth === ${width} && outcomes.length === 3 && outcomes.every((outcome, index) => {
          const body = outcome.shadowRoot?.querySelector('.enhanced-content');
          if (!body?.querySelector('p')?.checkVisibility() || body.querySelector('img[src], [onerror], script')
            || outcome.scrollWidth > outcome.clientWidth || body.innerText.includes('](')) return false;
          const anchors = [...body.querySelectorAll('a[href]')];
          const prefix = ['Waiting for deployment verification: ', 'Goal complete · ', 'Goal blocked · '][index];
          return body.innerText.startsWith(prefix + 'Integration and Enterprise Integration are deploying.')
            && anchors.length === 2 && anchors.every((a, i) => a.checkVisibility() && a.href === urls[i]
              && a.textContent === ['Integration', 'Enterprise Integration'][i] && a.target === '_blank'
              && a.relList.contains('noopener') && a.relList.contains('noreferrer'));
        });
      })()`), Boolean);
      const point = await page(`(() => {
        const link = (${statuses})[0].shadowRoot.querySelector('a[href]');
        link.addEventListener('click', event => { event.preventDefault(); link.dataset.hit = link.href; }, { once: true });
        link.scrollIntoView({ block: 'center' });
        const box = link.getClientRects()[0];
        return [box.left + box.width / 2, box.top + box.height / 2];
      })()`);
      await clickAt(...point);
      assert.equal(await page(`(${statuses})[0].shadowRoot.querySelector('a[href]').dataset.hit`), urls[0]);
      const clipped = `[Integration](${urls[0]}) and [Enterprise](https://example.org/build_(release)/artif`.padStart(200, 'x');
      const legacy = structuredClone(messages[0]);
      legacy.parts[0].resultText = legacy.parts[0].resultText.replace(`Waiting for deployment verification: ${links}`, clipped);
      await page(`(${chat}).messages = ${JSON.stringify([legacy])}`);
      await until(`${width}px: a clipped destination cannot become a second link`, () => page(`(() => {
        const body = (${statuses})[0]?.shadowRoot?.querySelector('.enhanced-content');
        const anchors = body?.querySelectorAll('a[href]');
        return body?.innerText.includes('Enterprise') && body.innerText.includes('link incomplete')
          && anchors.length === 1 && anchors[0].textContent === 'Integration'
          && anchors[0].href === ${JSON.stringify(urls[0])} && anchors[0].checkVisibility();
      })()`), Boolean);
      const angleUrl = 'https://example.org/build_(release';
      const intact = ` Literal \`](\` [Integration](<${angleUrl}>) and [Enterprise](${urls[1]})`.padStart(200, 'x');
      legacy.parts[0].resultText = legacy.parts[0].resultText.replace(clipped, intact);
      await page(`(${chat}).messages = ${JSON.stringify([legacy])}`);
      await until(`${width}px: literal delimiters preserve both complete links`, () => page(`(() => {
        const body = (${statuses})[0]?.shadowRoot?.querySelector('.enhanced-content');
        const anchors = body?.querySelectorAll('a[href]');
        return body?.querySelector('code')?.textContent === '](' && anchors.length === 2
          && anchors[0].textContent === 'Integration' && anchors[0].href === ${JSON.stringify(angleUrl)}
          && anchors[1].textContent === 'Enterprise' && anchors[1].href === ${JSON.stringify(urls[1])};
      })()`), Boolean);
      assert.equal(workflowImageRequests, 0, `${width}px: rendering workflow messages must not fetch images`);
    }
  }
  async function verifyVibeHistoryMenus() {
    const mountedView = `(${appRoot})?.querySelector('chat-view')`;
    const scrolledView = `(${appRoot})?.querySelector('#fixture-scrolled-reply')`;
    const wrappedText = 'This line contains enough ordinary words to wrap inside the transcript at either viewport width. '.repeat(3).trimEnd();
    const promptText = `History prompt: ${wrappedText}`;
    const questionnaireText = `Questionnaire: ${wrappedText}`;
    const replyText = 'History reply fixture';
    const originalDirection = await page(`(${mountedView}).getAttribute('dir')`);
    const replySelector = 'article[data-speaker="assistant"]:not(:has(formatted-text.codeflare-questionnaire))';
    await page(`(() => {
      const clipboard = navigator.clipboard;
      const original = Object.getOwnPropertyDescriptor(clipboard, 'writeText');
      window.fixtureHistoryCopies = [];
      Object.defineProperty(clipboard, 'writeText', { configurable: true,
        value: async text => { window.fixtureHistoryCopies.push(text); } });
      window.restoreFixtureClipboard = () => {
        if (original) Object.defineProperty(clipboard, 'writeText', original);
        else delete clipboard.writeText;
        delete window.fixtureHistoryCopies;
        delete window.restoreFixtureClipboard;
      };
    })()`);
    try {
      for (const width of [390, 1198]) {
        await send('Emulation.setDeviceMetricsOverride', { width, height: 650, deviceScaleFactor: 1, mobile: false });
        await afterRender();
        assert.equal(await page('innerWidth'), width);
        const history = [
          ['prompt', 'article[data-speaker="user"]', promptText, 'user', false],
          ['questionnaire', 'article:has(formatted-text.codeflare-questionnaire)', questionnaireText, 'assistant', true],
          ['reply', replySelector, replyText, 'assistant', false],
        ];
        const cases = [...history.map(([kind, selector, text]) => ({ kind, selector, text })),
          ...['ltr', 'rtl'].map(direction => ({ kind: 'reply', selector: replySelector, text: replyText, direction }))];
        for (const { kind, selector, text: expected, direction } of cases) {
          const toMessage = ([, , text, role, codeflareQuestionnaire]) => ({ role, parts: [{ type: 'text', text, codeflareQuestionnaire }] });
          const target = history.find(([type]) => type === kind);
          const filler = label => Array.from({ length: 20 }, (_, i) => ({
            role: 'user', parts: [{ type: 'text', text: label + ' fixture message ' + i }],
          }));
          const rows = direction ? [...filler('Earlier'), toMessage(target), ...filler('Later')]
            : [...history.filter(([type]) => type !== kind), target].map(toMessage);
          const savedReply = !direction && kind === 'reply';
          if (savedReply) rows.at(-1).entryId = 'vibe-history-reply';
          const view = direction ? scrolledView : mountedView;
          const expectedDirection = direction ?? 'ltr';
          const label = width + 'px ' + (direction ? 'scrolled ' + direction + ' reply' : 'latest ' + kind);
          const row = `${view}?.shadowRoot?.querySelector(${JSON.stringify(selector)})`;
          const menu = `(${row})?.querySelector('pi-message-actions-menu')`;
          const trigger = `(${menu})?.shadowRoot?.querySelector('button[aria-controls="actions"]')`;
          await page(`(async () => {
            const mounted = ${mountedView};
            (${scrolledView})?.remove();
            let chat = mounted;
            if (${Boolean(direction)}) {
              // The live shell owns its chat's messages and scroll state. Give the
              // earlier-reply fixture its own transcript with the same renderer and actions.
              chat = document.createElement('chat-view');
              chat.id = 'fixture-scrolled-reply';
              const { top, left, width, height } = mounted.getBoundingClientRect();
              chat.style.cssText = 'position:fixed;z-index:10;top:' + top + 'px;left:' + left
                + 'px;width:' + width + 'px;height:' + height + 'px';
              for (const prop of ['machineId', 'sessionId', 'contentRendering', 'messageActions',
                'messageActionContext', 'onMessageAction', 'onDisplayedMessageAction']) chat[prop] = mounted[prop];
              chat.behaviors = { ...mounted.behaviors, followTail: false, rememberPosition: false,
                automaticHistory: false, anchorEnhancements: false };
              chat.toggleAttribute('data-codeflare-embedded-vibe', mounted.hasAttribute('data-codeflare-embedded-vibe'));
              mounted.after(chat);
              chat.shadowRoot.adoptedStyleSheets = mounted.shadowRoot.adoptedStyleSheets;
              chat.messageTotal = chat.messageEnd = ${rows.length};
            }
            chat.setAttribute('dir', ${JSON.stringify(expectedDirection)});
            chat.messages = ${JSON.stringify(rows)};
            await chat.updateComplete;
            const transcript = chat.shadowRoot.querySelector('.chat');
            if (${Boolean(direction)}) {
              await (${menu})?.updateComplete;
              const button = ${trigger};
              if (button) transcript.scrollTop += button.getBoundingClientRect().top - Math.max(136, transcript.getBoundingClientRect().top + 24);
            } else {
              transcript.scrollTop = transcript.scrollHeight;
            }
          })()`);
          const placement = async () => direction ? (await inspectButton(trigger, { scrolled: true })).state : page(`(() => {
            const button = ${trigger};
            if (!button?.checkVisibility({ visibilityProperty: true })) return null;
            const box = button.getBoundingClientRect();
            const row = ${row};
            const reply = (${view}).shadowRoot.querySelector(${JSON.stringify(replySelector)});
            const agent = reply?.querySelector('pi-message-actions-menu');
            const text = row?.querySelector('formatted-text');
            const paragraph = text?.shadowRoot?.querySelector('.enhanced-content p');
            if (!agent?.checkVisibility() || !paragraph?.checkVisibility()) return null;
            const range = document.createRange();
            range.selectNodeContents(paragraph);
            const lines = [...range.getClientRects()].filter(rect => rect.width > 0);
            const frame = row.getBoundingClientRect();
            const textBox = text.getBoundingClientRect();
            const pixel = document.createElement('canvas').getContext('2d');
            const glyph = button.querySelector('span');
            const glyphBox = glyph.getBoundingClientRect();
            const surface = getComputedStyle(button, '::before');
            pixel.fillStyle = surface.backgroundColor;
            pixel.fillRect(0, 0, 1, 1);
            return { left: box.left, top: box.top, direction: getComputedStyle(button).direction,
              wrapped: new Set(lines.map(rect => rect.top)).size > 1,
              fullWidth: textBox.width >= frame.width - 30,
              overlaid: textBox.bottom > box.top && textBox.right > box.left && textBox.left < box.right,
              compactSurface: Math.abs(parseFloat(surface.width) - 2 * parseFloat(surface.height)) <= 1,
              centeredGlyph: Math.abs(glyphBox.top + glyphBox.bottom - box.top - box.bottom) <= 2,
              transparentBackground: Math.abs(pixel.getImageData(0, 0, 1, 1).data[3] - 229.5) <= 0.5 && getComputedStyle(glyph).opacity === '1',
              inset: box.left - frame.left, offsetDiff: frame.bottom - box.bottom - (reply.getBoundingClientRect().bottom - agent.getBoundingClientRect().bottom) };
          })()`);
          const before = await until(label + ' trigger is visible', placement,
            value => direction ? value?.ready === true : kind === 'reply' ? Boolean(value) : value?.wrapped === true);
          if (!direction) assert.ok(before.fullWidth && before.overlaid && before.compactSurface && before.centeredGlyph && before.transparentBackground,
            label + ' must keep full-width text beneath a short translucent trigger background');
          if (kind === 'reply') {
            assert.equal(before.direction, expectedDirection, label + ' trigger must inherit the tested direction');
          } else {
            assert.ok(before.inset >= -1 && before.inset <= 20 && Math.abs(before.offsetDiff) <= 1,
              label + ' trigger must stay on the lower left');
          }
          await press(trigger, { scrolled: Boolean(direction) });
          await until(label + ' opaque menu above its trigger and clear of the composer', () => page(`(() => {
            const popup = (${menu})?.shadowRoot?.querySelector('#actions:popover-open');
            const panel = (${row})?.querySelector('.msg-actions-panel');
            const trigger = ${trigger};
            const button = trigger?.getBoundingClientRect();
            const scrollTop = (${view})?.shadowRoot?.querySelector('.chat')?.scrollTop;
            const expanded = trigger?.getAttribute('aria-expanded');
            if (!popup || !panel || !button) return { open: Boolean(popup), expanded, scrollTop, button: button?.toJSON() };
            const box = popup.getBoundingClientRect();
            const composer = (${workflowEditor})?.getBoundingClientRect();
            const opacity = getComputedStyle(popup).opacity;
            const visible = panel.checkVisibility({ visibilityProperty: true, opacityProperty: true });
            let expectedEdge, actualEdge;
            if (${kind === 'reply'}) {
              const rtl = ${expectedDirection === 'rtl'};
              const viewport = window.visualViewport;
              expectedEdge = rtl ? Math.min(button.right, (viewport?.offsetLeft ?? 0) + (viewport?.width ?? innerWidth) - 8)
                : Math.max(button.left, (viewport?.offsetLeft ?? 0) + 8);
              actualEdge = rtl ? box.left : box.right;
            }
            const pixel = document.createElement('canvas').getContext('2d');
            pixel.fillStyle = getComputedStyle(panel).backgroundColor;
            pixel.fillRect(0, 0, 1, 1);
            const alpha = pixel.getImageData(0, 0, 1, 1).data[3];
            const checks = {
              above: box.height > 0 && box.bottom <= button.top + 1,
              clearOfComposer: Boolean(composer?.height) && button.bottom <= composer.top + 1 && box.bottom <= composer.top + 1,
              insideViewport: box.top >= -1 && box.left >= -1 && box.right <= innerWidth + 1,
              inwardEdge: expectedEdge === undefined || Math.abs(actualEdge - expectedEdge) <= 1,
              opaque: opacity === '1' && visible && alpha === 255,
            };
            return { open: true, expanded, checks, box: box.toJSON(), button: button.toJSON(),
              composer: composer?.toJSON(), scrollTop, expectedEdge, actualEdge, opacity, alpha };
          })()`), value => value?.checks && Object.values(value.checks).every(Boolean));
          if (savedReply) {
            assert.equal(await page(`Boolean((${row})?.querySelector('button[title="Go back to this message"]:enabled')
              ?.checkVisibility({ visibilityProperty: true, opacityProperty: true }))`),
              true, label + ' must still offer Go back for saved history');
          }
          assert.equal(await page(`Boolean((${row})?.querySelector('button[title="Clone session from this message"]'))`),
            false, label + ' must not offer the unsupported Clone action');
          const point = await until(label + ' readable menu and Copy action inside viewport', () => page(`(() => {
            const popup = (${menu})?.shadowRoot?.querySelector('#actions:popover-open');
            const info = (${row})?.querySelector('.msg-meta-details');
            const copy = (${row})?.querySelector('button.msg-action[title="Copy message"]:not(:disabled)');
            const visible = { visibilityProperty: true, opacityProperty: true };
            if (!popup || !info?.checkVisibility(visible) || !info.textContent.trim() || !copy?.checkVisibility(visible)
                || getComputedStyle(info).fontSize !== '14px') return null;
            const box = popup.getBoundingClientRect();
            const inside = (rect, outer) => rect.width > 0 && rect.height > 0 && rect.left >= outer.left - 1
              && rect.right <= outer.right + 1 && rect.top >= outer.top - 1 && rect.bottom <= outer.bottom + 1;
            const action = copy.getBoundingClientRect();
            if (!inside(box, { left: 0, top: 0, right: innerWidth, bottom: innerHeight }) || popup.scrollWidth > popup.clientWidth + 1
                || !inside(info.getBoundingClientRect(), box) || !inside(action, box)) return null;
            return { x: action.left + action.width / 2, y: action.top + action.height / 2 };
          })()`), Boolean);
          const opened = await placement();
          assert.ok(opened && Math.abs(opened.left - before.left) <= 1 && Math.abs(opened.top - before.top) <= 1,
            label + ' trigger must not move when opening');
          const copies = await page('window.fixtureHistoryCopies.length');
          await send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1, ...point });
          await send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', buttons: 0, clickCount: 1, ...point });
          await until(label + ' Copy writes the selected history text', () => page('window.fixtureHistoryCopies.slice(' + copies + ')'),
            values => values.length === 1 && values[0] === expected);
          if (width === 390 && direction === 'ltr') {
            const popup = `(${menu})?.shadowRoot?.querySelector('#actions:popover-open')`;
            if (!await page(`Boolean(${popup})`)) await press(trigger, { scrolled: true });
            await until(label + ' menu is open before scrolling', () => page(`Boolean(${popup})`), Boolean);
            const scrollTrigger = clipped => page(`(() => {
              const transcript = (${view}).shadowRoot.querySelector('.chat');
              const button = ${trigger};
              const bottom = transcript.getBoundingClientRect().bottom;
              const box = button.getBoundingClientRect();
              transcript.scrollTop += box.top - bottom + (${clipped} ? box.height / 2 : -8);
              const moved = button.getBoundingClientRect();
              return ${clipped} ? moved.top < bottom && moved.bottom > bottom : moved.top > bottom;
            })()`);
            assert.ok(await scrollTrigger(true), label + ' fixture partially clips the open menu trigger');
            await afterRender();
            assert.ok(await page(`(() => {
              const box = (${popup})?.getBoundingClientRect();
              const button = (${trigger})?.getBoundingClientRect();
              const composer = (${workflowEditor})?.getBoundingClientRect();
              if (!box || !button || !composer || box.height <= 0 || box.bottom > Math.min(button.top, composer.top) + 1) return false;
              return [...(${row}).querySelectorAll('button.msg-action:enabled')].some(action => {
                const hit = action.getBoundingClientRect();
                return action.checkVisibility({ visibilityProperty: true, opacityProperty: true })
                  && hit.width > 0 && hit.height > 0 && hit.left >= box.left - 1 && hit.right <= box.right + 1
                  && hit.top >= box.top - 1 && hit.bottom <= box.bottom + 1;
              });
            })()`), label + ' menu stays usable above the partly visible trigger and clear of the composer');
            assert.ok(await scrollTrigger(false), label + ' fixture scrolls the trigger below the transcript');
            await until(label + ' menu closes at the transcript edge', () => page(`!(${popup})
              && (${trigger})?.getAttribute('aria-expanded') === 'false'`), Boolean);
          } else if (await page(`(${trigger})?.getAttribute('aria-expanded') === 'true'`)) await press(trigger);
        }
        if (width === 390) {
          const longCell = 'LongIdentifier'.repeat(24);
          const markdown = ['| Item | Before | After | Notes |', '| --- | --- | --- | --- |',
            '| table row | ' + longCell + ' | ' + longCell + ' | Last cell |'].join('\n');
          await page(`(async () => {
            const mounted = ${mountedView};
            (${scrolledView})?.remove();
            const transcript = mounted.shadowRoot.querySelector('.chat');
            // Exercise the first usable paint for both rich and plain replies.
            for (const text of ${JSON.stringify([markdown + '\n\n```js\nconsole.log(1)\n```', markdown])}) {
              mounted.messages = [{ role: 'assistant', parts: [{ type: 'text', text }] }];
              await mounted.updateComplete;
              const part = transcript.querySelector('article.msg.assistant formatted-text');
              await part.updateComplete;
              const table = () => part.shadowRoot.querySelector('.table-scroll');
              transcript.scrollTop = transcript.scrollHeight;
              const first = table();
              if (!first || first.scrollWidth <= first.clientWidth) throw Error('Expected a wide table on first paint');
              first.scrollLeft = first.scrollWidth;
              const end = first.scrollLeft;
              if (text.includes('console.log(1)')) {
                // The packaged highlighter mounts its own preview after the
                // Markdown pass. Wait for visible output, not the source code.
                const enhanced = () => {
                  const renderer = part.shadowRoot.querySelector('pi-web-content-renderer');
                  const preview = renderer?.shadowRoot?.querySelector('pi-web-highlighted-code');
                  const code = preview?.shadowRoot?.querySelector('code');
                  return code?.checkVisibility() && code.textContent.trim() === 'console.log(1)';
                };
                for (let frame = 0; !enhanced() && frame < 120; frame++) await new Promise(requestAnimationFrame);
                if (!enhanced()) throw Error('Mixed reply never rendered the enhanced code block');
              } else await new Promise(requestAnimationFrame);
              if (!end || Math.abs(table().scrollLeft - end) > 1) throw Error('Preview reset horizontal reading position');
              table().scrollLeft = 0;
            }
          })()`);
          const viewport = await until('wide table uses the reply width and has a reachable scroll surface', () => page(`(() => {
            const chat = ${mountedView};
            const row = chat?.shadowRoot?.querySelector(${JSON.stringify(replySelector)});
            const text = row?.querySelector('formatted-text');
            const scroll = text?.shadowRoot?.querySelector('.table-scroll');
            const menu = row?.querySelector('pi-message-actions-menu');
            if (!scroll?.checkVisibility() || !menu?.checkVisibility() || scroll.scrollWidth <= scroll.clientWidth
                || scroll.getBoundingClientRect().width < row.getBoundingClientRect().width - 30) return null;
            const box = scroll.getBoundingClientRect();
            const x = box.left + box.width / 2, y = box.bottom - 8;
            if (!scroll.contains(text.shadowRoot.elementFromPoint(x, y)) || menu.getBoundingClientRect().top >= box.bottom) return null;
            return { x, y, deltaX: scroll.scrollWidth };
          })()`), Boolean);
          await send('Input.dispatchMouseEvent', { type: 'mouseWheel', ...viewport, deltaY: 0 });
          await until('horizontal wheel reaches the last table column', () => page(`(() => {
            const row = (${mountedView}).shadowRoot.querySelector(${JSON.stringify(replySelector)});
            const scroll = row.querySelector('formatted-text').shadowRoot.querySelector('.table-scroll');
            const last = scroll.querySelector('tbody tr:last-child td:last-child');
            return scroll.scrollLeft > 0 && last.getBoundingClientRect().right <= scroll.getBoundingClientRect().right + 1;
          })()`), Boolean);
          const tableMenu = `(${mountedView}).shadowRoot.querySelector(${JSON.stringify(replySelector)}).querySelector('pi-message-actions-menu')`;
          await press(`(${tableMenu}).shadowRoot.querySelector('button[aria-controls="actions"]')`);
          await until('wide table menu opens after scrolling', () => page(`Boolean((${tableMenu}).shadowRoot.querySelector('#actions:popover-open'))`), Boolean);
          await press(`(${tableMenu}).shadowRoot.querySelector('button[aria-controls="actions"]')`);
        }
      }
    } finally {
      await page(`(() => {
        (${scrolledView})?.remove();
        const chat = ${mountedView};
        const direction = ${JSON.stringify(originalDirection)};
        if (direction === null) chat?.removeAttribute('dir');
        else chat?.setAttribute('dir', direction);
        window.restoreFixtureClipboard();
      })()`);
      await send('Emulation.setDeviceMetricsOverride', { width: 1198, height: 650, deviceScaleFactor: 1, mobile: false });
    }
  }
  await verifyVibeNotificationsDefault();
  async function verifyVibeNotificationsDefault() {
    assert.deepEqual(await page(`(async () => {
      const filesToggle = ${expandFiles};
      const main = ${appRoot}.querySelector('main.chat-view');
      const area = main.appendChild(document.createElement('notification-area'));
      try {
        area.groups = [{ items: [{ id: 'notice-default', severity: 'info', source: 'browser', message: 'Fixture notice' }] }];
        await area.updateComplete;
        const toggle = area.shadowRoot.querySelector('.notification-toggle');
        const compareChevron = () => {
          const icon = toggle.querySelector('svg'), filesIcon = filesToggle.querySelector('svg');
          const style = getComputedStyle(icon), reference = getComputedStyle(filesIcon);
          const shape = icon.querySelector('path').getBBox(), filesShape = filesIcon.querySelector('path').getBBox();
          const clear = area.shadowRoot.querySelector('.notification-clear');
          return ['width', 'height', 'strokeWidth', 'strokeLinecap', 'strokeLinejoin'].every(key => style[key] === reference[key])
            && shape.width === filesShape.width && shape.height === filesShape.height
            && Math.abs(toggle.getBoundingClientRect().left - filesToggle.getBoundingClientRect().left) < 1
            && parseFloat(getComputedStyle(toggle).borderInlineStartWidth) > 0
            && [clear, clear.parentElement].every(node => getComputedStyle(node).borderInlineStartWidth === '0px');
        };
        const initial = toggle.getAttribute('aria-expanded');
        const collapsedStyle = compareChevron();
        const message = 'goal_wait is disabled by Codeflare policy.';
        area.groups = [{ items: [{ id: 'notice-policy', severity: 'warning', source: 'session', message }] }];
        await area.updateComplete;
        if ((${eventsToggle}).getAttribute('aria-pressed') !== 'false' || !area.shadowRoot.querySelector('.notification-count.warning')?.checkVisibility()) {
          throw Error('A warning must be visible in Notifications with Events hidden');
        }
        toggle.click();
        await area.updateComplete;
        if (!area.shadowRoot.textContent.includes(message)) throw Error('Policy warning reason is missing');
        const opened = toggle.getAttribute('aria-expanded');
        const expandedStyle = compareChevron();
        toggle.click();
        await area.updateComplete;
        const closed = toggle.getAttribute('aria-expanded');
        area.groups = [{ items: [{ id: 'notice-error', severity: 'error', source: 'browser', message: 'Fixture error' }] }];
        await area.updateComplete;
        return [initial, opened, closed, toggle.getAttribute('aria-expanded'), collapsedStyle, expandedStyle];
      } finally { area.remove(); }
    })()`), ['false', 'true', 'false', 'true', true, true],
    'Notifications retain disclosure and error reveal, match the Files chevron and divider, and leave Clear without a divider');
  }
  const { loadedAt, selected } = await state();
  await press(expandFiles);
  await until('stock Files preview opens to the right of Chat', split, Boolean);
  await until('Events stays at the right edge when the Chat header has no Files chevron', () => page(`(() => {
    const button = ${eventsToggle};
    const frame = button?.closest('.mobile-tabs-frame');
    return button?.checkVisibility() && !(${expandFiles})?.checkVisibility()
      && Math.abs(button.getBoundingClientRect().right - frame.getBoundingClientRect().right) <= 1;
  })()`), Boolean);
  await press(collapseFiles);
  await until('Chat remains visible with the Files pane closed', closed, Boolean);
  await press(expandFiles);
  await until('Files can reopen beside Chat', split, Boolean);
  const reopened = await state();
  assert.equal(reopened.loadedAt, loadedAt, 'toggling Files must not reload Chat');
  assert.equal(reopened.selected, selected, 'toggling Files must keep the same conversation');
  await send('Page.reload');
  await until('the saved open Files pane is restored on reload', async () =>
    (await state()).loadedAt !== loadedAt && await split(), Boolean);
  await until('embedded Terminal ready for explicit invalidation', () => page('window.fixtureTerminalStarted'), Boolean);
  await invalidateTerminal();
  assert.deepEqual(startupEvents.filter(event => event.pathname.endsWith('/terminal.list') && event.requested), [],
    'embedded startup and explicit invalidation do not request terminal inventory');
  await refreshAfterBrowserResume();
  assert.deepEqual(startupEvents.filter(event => event.pathname.startsWith(attachment)
    && event.pathname.endsWith('/terminal.list-runs') && event.requested), [],
    'embedded startup and browser resume do not look up workspace deletion runs');
  assert.deepEqual(await page(`(async () => {
    const app = document.querySelector('pi-web-app');
    const originalFetch = window.fetch;
    const originalTimeout = AbortSignal.timeout;
    const requests = [], reports = [], errors = [];
    const scope = { kind: 'projects', machineId: 'local' };
    const base = location.pathname;
    window.fetch = async (input, options) => {
      const target = new URL(input instanceof Request ? input.url : input, location.href);
      if (target.pathname === base + '_diagnostic') {
        reports.push(JSON.parse(options.body));
        return new Response(null, { status: 204 });
      }
      if (target.pathname === base + 'api/machines/local/navigation/projects') {
        requests.push({ requestId: new Headers(options?.headers).get('x-codeflare-vibe-request-id'),
          method: options?.method ?? 'GET', body: options?.body ?? null });
        throw new TypeError('Failed to fetch');
      }
      return originalFetch(input, options);
    };
    const rejected = async operation => {
      try { await operation(); }
      catch (error) { errors.push(error.message); }
    };
    try {
      AbortSignal.timeout = undefined;
      await rejected(() => app.navigationOrder.load(scope));
      const reportsWithoutTimeout = reports.length;
      AbortSignal.timeout = originalTimeout;
      await rejected(() => app.navigationOrder.load(scope));
      await rejected(() => app.navigationOrder.load(scope));
      await rejected(() => app.navigationOrder.port.save(scope, ['fixture-project'], 3));
      return { attempts: requests.map(({ method, body }) => [method, body]), reportsWithoutTimeout,
        reports: reports.map(report => [report.operation, requests.findIndex(request => request.requestId === report.requestId),
          Object.keys(report).sort().join(',')]), errors };
    } finally { AbortSignal.timeout = originalTimeout; window.fetch = originalFetch; }
  })()`), {
    attempts: [['GET', null], ['GET', null], ['GET', null], ['PUT', JSON.stringify({ ids: ['fixture-project'], revision: 3 })]],
    reportsWithoutTimeout: 0,
    reports: [['navigation-load', 1, 'operation,requestId'], ['navigation-save', 3, 'operation,requestId']],
    errors: Array(4).fill('Failed to fetch'),
  }, 'navigation diagnostics preserve the original failure and PUT body without replay, even when bounded reporting is unavailable');
  progress.step = 'embedded discovery';
  await verifyEmbeddedDiscovery('rejected');
  await verifyEmbeddedDiscovery('replaced');
  await verifyEmbeddedDiscovery('ambiguous');

  progress.step = 'transcript recovery and Stop';
  await verifyTranscriptSnapshotRecovery();
  streamingFixture = true;
  try {
    await navigate(bound);
    const stop = `${workflowButtons}?.querySelector('[data-composer-action="stop"]')`;
    await until('Stop becomes available on the attached streaming conversation', () => page(`Boolean(${stop} && !${stop}.disabled)`), Boolean);
    await press(stop);
    await until('Chat surfaces the Stop failure', () => page(`(() => {
      const area = document.querySelector('pi-web-app')?.shadowRoot?.querySelector('notification-area');
      return area?.shadowRoot?.textContent.includes('Chat service unavailable');
    })()`), Boolean);
    // Observe beyond the stock transport's initial 500 ms retry interval.
    await delay(700);
    assert.deepEqual(stopRequests, [{ cwd }], 'Stop sends one scoped request; an unconfirmed Stop is not replayed');
  } finally { streamingFixture = false; }

  progress.step = 'Private Input and history reload';
  await runSeparately('Private Input and history reload', verifyPrivateInputSaveAndHistoryReload);
  async function verifyPrivateInputSaveAndHistoryReload() {
    const transcript = "document.querySelector('pi-web-app')?.shadowRoot?.querySelector('chat-view')?.shadowRoot";
    const formRoot = `${transcript}?.querySelector('pi-web-transcript-renderer')?.shadowRoot?.querySelector('pi-web-private-input')?.shadowRoot`;
    const field = `${formRoot}?.querySelector('#secret-single-line:enabled')`;
    const messages = () => page(`Array.from(${transcript}?.querySelectorAll('formatted-text') ?? []).flatMap(part => {
      const rendered = part.shadowRoot?.querySelector('.formatted');
      return rendered?.checkVisibility({ opacityProperty: true, visibilityProperty: true }) ? [rendered.innerText.trim()] : [];
    })`);
    const waitForTail = caughtUp => until('bounded tail renders in the same conversation', messages,
      texts => texts.includes('Latest bounded page') && !texts.includes('Earlier bounded page')
        && texts.includes(catchUpMarker) === caughtUp);
    const formState = () => page(`(() => {
      const form = ${formRoot};
      return { mounted: !!form, section: !!form?.querySelector('section'), busy: form?.querySelector('section')?.getAttribute('aria-busy') === 'true',
        enabled: !!(${field}), recovery: Array.from(form?.querySelectorAll('button:enabled') ?? [])
          .some(button => button.textContent.trim() === 'Check status'),
        saved: form?.querySelector('[role="status"]')?.textContent.trim() === 'File saved.' };
    })()`);
    let milestone;
    async function reloadBoundedTail() {
      // A short tail can trigger stock automatic history loading immediately.
      // Hold the response until after checking the tail and the Save flow.
      earlierPage = { ...Promise.withResolvers(), requests: 0 };
      privateSocketJoined = false;
      let openSocket;
      allowTriageJoin = new Promise(resolve => { openSocket = resolve; });
      try {
        milestone = 'opening the selected conversation';
        // Exercise the server tail on reload, not the stock cache of earlier pages.
        await page(`Object.keys(sessionStorage).filter(key => key.startsWith('pi-web:chat-history:v2:'))
          .forEach(key => sessionStorage.removeItem(key))`);
        await reload();
        milestone = 'rendering the initial bounded tail';
        await waitForTail(false);
        milestone = 'rendering the bounded tail after socket catch-up';
        openSocket();
        // A visible row from the second snapshot proves that it was applied,
        // not just downloaded while the initial renderer is still mounted.
        await waitForTail(true);
      } finally {
        openSocket();
        allowTriageJoin = undefined;
      }
    }
    privateHistoryFixture = true;
    try {
      await reloadBoundedTail();
      await until('Private input matches the questionnaire tint and accent', () => page(`(() => {
        const field = ${field};
        const section = field?.closest('section');
        if (!section) return false;
        const expected = document.createElement('span');
        expected.style.background = 'var(--pi-chat-user-bg, color-mix(in srgb, var(--pi-accent) 6%, var(--pi-bg)))';
        expected.style.color = 'var(--codeflare-prompt-focus, var(--pi-accent))';
        section.append(expected);
        const match = getComputedStyle(section).backgroundColor === getComputedStyle(expected).backgroundColor
          && getComputedStyle(section).borderRightColor === getComputedStyle(expected).color
          && getComputedStyle(section).borderRightWidth === '4px'
          && getComputedStyle(section.querySelector('h3')).fontWeight === '400';
        expected.remove();
        return match;
      })()`), Boolean);
      milestone = 'reconciling equivalent private input';
      const refreshOffset = privateOperations.length;
      assert.equal(await page(`(async () => {
        const field = ${field};
        const view = (${transcript}).host;
        field.value = 'synthetic-unsent';
        view.messages = view.messages.map(row => ({ ...row, parts: row.parts.map(part => {
          const record = part.details?.privateInput;
          return record ? { ...part, details: { ...part.details,
            privateInput: Object.fromEntries(Object.entries(record).reverse()) } } : part;
        }) }));
        await view.updateComplete;
        await new Promise(requestAnimationFrame);
        const unchanged = (${field}) === field && field.type === 'password' && field.value === 'synthetic-unsent';
        field.value = '';
        return unchanged;
      })()`), true, 'Ordinary transcript reconciliation preserves the active masked form');
      assert.equal(privateOperations.length, refreshOffset);
      milestone = 'clearing a draft after a destination change';
      const updateDestination = destination => page(`(() => {
        const view = (${transcript}).host;
        view.messages = view.messages.map(row => ({ ...row, parts: row.parts.map(part => {
          const record = part.details?.privateInput;
          return record ? { ...part, details: { ...part.details,
            privateInput: { ...record, destination: ${JSON.stringify(destination)} } } } : part;
        }) }));
      })()`);
      const emptyMaskedField = destination => page(`(() => {
        const input = ${field};
        return input?.type === 'password' && input.value === ''
          && input.closest('section').querySelector('.destination').textContent === ${JSON.stringify(destination)};
      })()`);
      await page(`(() => {
        const field = ${field};
        field.value = 'synthetic-stale-draft';
        window.fixtureRetiredPrivateField = field;
      })()`);
      try {
        privateStatusDestination = changedPrivateDestination;
        await updateDestination(privateStatusDestination);
        await until('changed destination shows an empty masked field', () => emptyMaskedField(changedPrivateDestination), Boolean);
        assert.equal(await page(`window.fixtureRetiredPrivateField?.value === ''`), true, 'Destination change clears the retired field');
        assert.deepEqual(privateOperations.slice(refreshOffset), ['status']);
      } finally {
        await page(`delete window.fixtureRetiredPrivateField`);
      }
      privateStatusDestination = privateRequest.destination;
      await updateDestination(privateStatusDestination);
      await until('original destination is ready for the Save cases', () => emptyMaskedField(privateRequest.destination), Boolean);
      const checkStatus = () => page(`Array.from((${formRoot}).querySelectorAll('button:enabled')).find(b => b.textContent.trim() === 'Check status').click()`);
      const statusOnly = async () => {
        await until('waiting request offers only Check status', formState, view => view?.recovery && !view.busy);
        assert.deepEqual(await page(`Array.from((${formRoot}).querySelectorAll('button:enabled'), b => b.textContent.trim())`), ['Check status']);
        assert.equal(await page(`!!(${formRoot}).querySelector('.secret')`), false);
      };
      for (const response of ['unavailable', 'active']) {
        milestone = `recovering a ${response} waiting response`;
        const offset = privateOperations.length;
        await page(`(() => {
          const field = ${field};
          field.value = ${JSON.stringify('synthetic-' + response)};
          field.form.querySelector('button[type="submit"]').click();
        })()`);
        await statusOnly();
        const expected = [response + '-submit'];
        assert.deepEqual(privateOperations.slice(offset), expected);
        await checkStatus();
        expected.push('status');
        if (response === 'active') {
          await statusOnly();
          assert.deepEqual(privateOperations.slice(offset), expected);
          await checkStatus();
          expected.push('status');
        }
        await until('inactive waiting allows empty masked entry', () => emptyMaskedField(privateRequest.destination), Boolean);
        assert.deepEqual(privateOperations.slice(offset), expected);
      }
      milestone = 'clicking Save';
      await until('stock transcript renderer submits Private input once', () => page(`(() => {
        if (window.fixturePrivateSaveClicked) return true;
        const field = ${field};
        const save = field?.form?.querySelector('button[type="submit"]:enabled');
        if (field?.type !== 'password' || !field.checkVisibility() || !save?.checkVisibility()) return false;
        field.value = ${JSON.stringify(privateFixtureValue)};
        window.fixturePrivateSaveClicked = true;
        save.click();
        return true;
      })()`), Boolean);
      milestone = 'awaiting the scoped Submit';
      await until('the fixture receives the scoped Submit', () => [...privateOperations], operations => operations.includes('submit') || operations.includes('invalid'));
      assert.ok(savedPrivateInput && !privateOperations.includes('invalid'), 'the fixture committed the valid synthetic Submit');
      assert.equal(privateOperations.filter(operation => operation === 'submit').length, 1, 'the scoped browser client sends one submit');
      milestone = 'awaiting Check status';
      await until('lost Save response offers status recovery', formState, view => view?.recovery);
      const recoveryOffset = privateOperations.length;
      await until('check status after the lost acknowledgement', () => page(`(() => {
        if (window.fixturePrivateStatusClicked) return true;
        const check = Array.from(${formRoot}?.querySelectorAll('button:enabled') ?? [])
          .find(button => button.textContent.trim() === 'Check status');
        if (!check) return false;
        window.fixturePrivateStatusClicked = true;
        check.click();
        return true;
      })()`), Boolean);
      const waitForSaved = () => until('Private input renders the saved outcome', formState, view => view?.saved);
      milestone = 'awaiting the recovered saved outcome';
      await waitForSaved();
      const recoveryOperations = privateOperations.slice(recoveryOffset);
      assert.ok(recoveryOperations.length > 0 && recoveryOperations.every(operation => operation === 'status'),
        'the recovery action issues only scoped, secret-free status requests');
      await page(`(() => {
        const button = [...(${formRoot})?.querySelectorAll('button:enabled') ?? []].find(b => b.textContent.trim() === 'Notify agent');
        if (!button) throw Error('Expected notification recovery');
        button.click();
      })()`);
      await until('Settled Private input is no longer visible in history', formState, view => !view.section);
      const readingPosition = () => page(`(() => {
        const chat = (${transcript}).querySelector('.chat');
        const reply = Array.from(chat.querySelectorAll('article[data-speaker="assistant"] formatted-text'))
          .map(part => part.shadowRoot?.querySelector('.formatted'))
          .find(text => text?.innerText.trim() === 'History row 13');
        if (!reply || chat.scrollHeight <= chat.clientHeight) throw Error('Expected a scrollable tail with a reading anchor');
        const viewport = chat.getBoundingClientRect();
        const rect = reply.getBoundingClientRect();
        return {
          x: viewport.left + viewport.width / 2, y: viewport.top + viewport.height / 2,
          bottomGap: chat.scrollHeight - chat.clientHeight - chat.scrollTop,
          following: chat.getRootNode().host.followingLive,
          visible: rect.height > 0 && rect.top >= viewport.top && rect.bottom <= viewport.bottom,
          offset: rect.top - viewport.top, centerDelta: rect.top - viewport.top - viewport.height / 2,
        };
      })()`);
      const wheel = ({ x, y }, deltaY) => send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY });
      const prompt = { role: 'user', content: [{ type: 'text', text: 'Prompt during history load' }] };
      const answer = { role: 'assistant', streamId: 'live-history-answer', content: [{ type: 'text', text: 'Reply during history load' }] };
      const partial = 'Reply during';
      const live = (type, seq, fields) => {
        for (const socket of triageSockets.clients) socket.send(JSON.stringify({ type, seq, ...fields }));
      };
      const assertPair = (texts, reply) => assert.deepEqual(
        texts.filter(text => [prompt.content[0].text, partial, answer.content[0].text].includes(text)),
        [prompt.content[0].text, reply], 'one prompt followed by one reply');
      const checkEarlier = async ({ retryWithEvents = false } = {}) => {
        const earlier = `(${transcript}).querySelector('.history-load-button:enabled')`;
        await until('manual paging available in scrollable history', () => page(`!!(${earlier})`), Boolean);
        assert.equal(earlierPage.requests, 0);
        await page(`(${earlier}).click()`);
        await until('manual paging requests earlier history', () => earlierPage.requests, Boolean);
        assert.equal(earlierPage.requests, 1);
        assert.equal(earlierPage.limit, '100', 'retain native bounded page size');
        if (retryWithEvents) {
          await press(eventsToggle);
          await afterRender(); // Finish the toggle frame before the stalled response arrives.
          assert.equal(await page(`(${eventsToggle}).getAttribute('aria-pressed')`), 'true');
          earlierPage.resolve('stall');
          earlierPage = { ...Promise.withResolvers(), requests: 0 };
          const retry = `(${transcript}).querySelector('.history-load-button:enabled')`;
          await until('manual retry is available with Events shown', () => page(`!!(${retry})`), Boolean);
          await afterRender();
          assert.equal(earlierPage.requests, 0, 'a stalled page must not retry automatically');
          await page(`(${retry}).click()`);
          await until('manual retry requests the same earlier page', () => earlierPage.requests, Boolean);
          assert.equal(earlierPage.requests, 1);
          await press(eventsToggle);
        }
        // Reload can restore a mid-history position. Start at the tail, then let
        // a real upward wheel gesture pause native follow before the prepend.
        await afterRender();
        const initial = await readingPosition();
        if (initial.bottomGap > 1) await wheel(initial, initial.bottomGap + 1);
        const tail = await until('scroll to the bounded tail', readingPosition, pos => pos.bottomGap <= 1);
        assert.ok(tail.centerDelta < 0, 'the reading target must be above the tail viewport center');
        await wheel(tail, tail.centerDelta);
        let previous;
        const before = await until('upward wheel settles on the visible reply with follow paused', readingPosition, pos => {
          const reading = pos.following === false && pos.visible && pos.bottomGap > 1;
          const settled = reading && previous !== undefined && Math.abs(pos.offset - previous) <= 1;
          previous = reading ? pos.offset : undefined;
          return settled;
        });
        if (retryWithEvents) {
          live('message.append', 1, { message: prompt });
          live('message.end', 2, { message: prompt });
          live('assistant.start', 3, { message: { ...answer, content: [] } });
          live('assistant.delta', 4, { streamId: answer.streamId, text: partial });
          assertPair(await until('partial reply before prepend', messages, texts => texts.includes(partial)), partial);
        }
        earlierPage.resolve();
        await until('earlier page precedes the bounded tail', messages, texts => {
          const first = texts.indexOf('Earlier bounded page');
          const tail = texts.indexOf('Latest bounded page');
          return first >= 0 && first < tail && texts.lastIndexOf('Earlier bounded page') === first
            && texts.lastIndexOf('Latest bounded page') === tail;
        });
        await afterRender();
        const after = await readingPosition();
        assert.ok(after.visible && Math.abs(after.offset - before.offset) <= 1,
          `Prepending moved the visible reply: ${JSON.stringify({ before, after })}`);
        if (retryWithEvents) {
          // Until both live assertions pass, no snapshot can supply the pair.
          assertPair(await messages(), partial);
          live('message.end', 5, { message: answer });
          const finalText = answer.content[0].text;
          // Offscreen Markdown can defer painting the final suffix. Verify
          // the live projection before moving the reader or allowing a snapshot.
          const projected = () => page(`(${transcript}).host.messages.flatMap(row =>
            row.parts.filter(part => part.type === 'text').map(part => part.text))`);
          assertPair(await until('completed reply after prepend', projected, rows => rows.includes(finalText)), finalText);
          await afterRender();
          const paused = await readingPosition();
          assert.ok(!paused.following && paused.visible && Math.abs(paused.offset - before.offset) <= 1,
            'Completing the offscreen reply must not move the paused reader');
          await wheel(paused, paused.bottomGap + 1);
          await until('completed reply in view', readingPosition, pos => pos.bottomGap <= 1);
          assertPair(await until('rendered final pair before snapshot', messages, rows => rows.includes(finalText)), finalText);
          const marker = 'Saved live pair caught up';
          savedLiveRows = [{ ...prompt, entryId: 'live-user' }, { ...answer, entryId: 'live-assistant' },
            { role: 'user', entryId: 'live-snapshot', content: [{ type: 'text', text: marker }] }];
          await page(`document.querySelector('pi-web-app').refreshSelectedTranscript()`);
          assertPair(await until('saved pair reconciled', messages, rows => rows.includes(marker)), finalText);
        }
      };
      milestone = 'checking earlier history before reload';
      await checkEarlier();
      await reloadBoundedTail();
      milestone = 'checking retained request and outcome after reload';
      assert.equal(await page(`!!(${formRoot})`), false, 'Acknowledged input does not remount on transcript reload');
      assert.equal(await page(`(() => {
        const rows = (${transcript}).host.messages;
        return rows.some(row => row.parts.some(part => part.toolName === 'request_private_input'
          && part.details?.privateInput?.requestId === ${JSON.stringify(privateRequest.requestId)}))
          && rows.some(row => row.parts.some(part => part.customType === 'private-input.outcome'
            && part.details?.requestId === ${JSON.stringify(privateRequest.requestId)} && part.details.status === 'saved'));
      })()`), true, 'Reload retains the persisted request and outcome without the interactive card');
      milestone = 'checking manual history retry with Events shown after reload';
      await checkEarlier({ retryWithEvents: true });
      assert.equal(privateOperations.filter(operation => operation === 'submit').length, 1, 'reload and recovery never resend the value');
      for (const operation of ['unavailable-submit', 'active-submit']) {
        assert.equal(privateOperations.filter(received => received === operation).length, 1, 'recovery never replays the prior value');
      }
      assert.ok(privateOperations.every(operation => ['status', 'submit', 'unavailable-submit', 'active-submit', 'notify'].includes(operation)));

      // The next fixture reuses this session ID with a different transcript.
      milestone = 'restoring live follow before questionnaire replay';
      // Mounted Chat delegates the navigation buttons to the editor. Use the same handler.
      await page(`(${transcript}).host.jumpToEnd()`);
      await afterRender();
      await until(milestone, readingPosition, pos => pos.bottomGap <= 1 && pos.following === true);
    } catch (cause) {
      const view = await formState().catch(() => undefined);
      const visible = await messages().catch(() => []);
      const history = { tail: visible.includes('Latest bounded page'), catchUp: visible.includes(catchUpMarker),
        earlier: visible.includes('Earlier bounded page'), earlierRequests: earlierPage?.requests ?? 0 };
      throw Error(`Private input qualification failed while ${milestone}: operations=${JSON.stringify(privateOperations)}; form=${JSON.stringify(view)}; history=${JSON.stringify(history)}`, { cause });
    } finally {
      earlierPage?.resolve();
      earlierPage = undefined;
      privateHistoryFixture = false;
      savedLiveRows = [];
      privateSocketJoined = false;
      for (const socket of triageSockets.clients) socket.terminate();
    }
  }

  progress.step = 'review triage and questionnaire history';
  await runSeparately('review triage and questionnaire history', verifyVisibleReviewTriage);
  progress.step = 'embedded loader clearance';
  await verifyLoaderClearance();
  async function verifyLoaderClearance() {
    // Keep the document load pending without delaying the real client module.
    loaderImage = Promise.withResolvers();
    try {
      await page(`(() => {
        const frame = document.createElement('iframe');
        frame.id = 'loader-probe';
        frame.addEventListener('load', () => { frame.dataset.loaded = 'yes'; });
        frame.addEventListener('codeflare-loader-cleared', () => {
          const doc = frame.contentDocument;
          doc.documentElement.dataset.brandFont = 'source-sans-3';
          frame.dataset.clearance = doc.documentElement.hasAttribute('data-pi-web-loading') ? 'marked'
            : frame.dataset.loaded || doc.readyState === 'complete' ? 'late' : 'early';
        }, { once: true });
        frame.src = ${JSON.stringify(app(bound))};
        document.body.append(frame);
      })()`);
      const read = () => page(`({ ...document.getElementById('loader-probe').dataset })`);
      const observed = await until('prepared client reports clearance before load', read, value => value.clearance || value.loaded);
      assert.deepEqual(observed, { clearance: 'early' });
      await until('image holds iframe load', () => loaderImage.requested, Boolean);
      // REQ-AGENT-340: a slow plugin must not expose stock Chat styling.
      await until('styled Chat before plugin activation', () => page(`(() => {
        const doc = document.getElementById('loader-probe').contentDocument;
        const chat = doc.querySelector('pi-web-app')?.shadowRoot?.querySelector('chat-view');
        if (!chat?.shadowRoot || doc.defaultView.fixtureSelection) return false;
        const style = node => doc.defaultView.getComputedStyle(node);
        if (style(doc.documentElement).getPropertyValue('--codeflare-chrome-ready').trim() !== '1'
            || style(chat).getPropertyValue('--codeflare-speaker-edge').trim() !== '2px') return false;
        let probe = chat.shadowRoot.querySelector('#font-probe');
        if (!probe) {
          probe = doc.createElement('span');
          probe.id = 'font-probe';
          probe.append('Text', doc.createElement('code'));
          probe.lastChild.textContent = 'Code';
          chat.shadowRoot.append(probe);
        }
        return [[probe, 'Source Sans 3'], [probe.lastChild, 'JetBrains Mono']].every(([node, family]) =>
          style(node).fontFamily.includes(family)
          && [...doc.fonts].some(face => face.family.includes(family) && face.status === 'loaded'));
      })()`), Boolean);
      loaderImage.resolve();
      await until('held frame finishes loading', read, value => value.loaded === 'yes');
    } finally {
      loaderImage.resolve();
      loaderImage = undefined;
      await page(`document.getElementById('loader-probe')?.remove()`);
    }
  }

  async function verifyVisibleReviewTriage() {
    const saved = await mkdtemp(join(tmpdir(), 'pi-web-questionnaire-'));
    reviewTriageFixture = true;
    reportSnapshots = 0;
    const firstRequest = startupEvents.length;
    let openSocket;
    allowTriageJoin = new Promise(resolve => { openSocket = resolve; });
    const waitForSocketCatchUp = async (label, requestOffset, previousSocket) => {
      await until(label + ' subscribes to live events', () => [...triageSockets.clients], sockets =>
        sockets.length === 1 && sockets[0] !== previousSocket && sockets[0].readyState === sockets[0].OPEN);
      // Do not publish into the race between the initial and socket-join snapshots.
      await until(label + ' completes its socket-join snapshot', () => startupEvents.slice(requestOffset)
        .filter(event => event.finished && event.pathname.endsWith(`/${bound}/transcript-snapshot`)).length,
        count => count >= 2);
    };
    try {
      await reload();
      const tableVisible = () => page(`(() => {
        const chat = document.querySelector('pi-web-app')?.shadowRoot?.querySelector('chat-view');
        const root = chat?.shadowRoot;
        const parts = [...(root?.querySelectorAll('formatted-text') ?? [])];
        const tables = parts.flatMap(part => [...(part.shadowRoot?.querySelectorAll('table') ?? [])])
          .filter(x => x.checkVisibility() && x.textContent.includes('Stop diagnostics'));
        const corrections = parts.filter(part => part.checkVisibility() && part.shadowRoot?.textContent.includes('Previous triage report superseded fixture'));
        const privateMessage = parts.some(part => part.checkVisibility() && /Review is ready for triage|Internal FIX handoff fixture|Unrelated system fixture|Validator paused|Validator resumed/.test(part.shadowRoot?.textContent ?? ''));
        return { ready: corrections.length === 1 && !privateMessage, reports: tables.length,
          received: chat?.messages?.filter(row => row.entryId === 'triage-report').map(row => row.role),
          hasDecision: tables[0]?.querySelectorAll('tbody td').length === 5 && tables[0].textContent.includes('Add request ID | stage') };
      })()`);
      await until('the fresh Chat shows its initial snapshot before the report', tableVisible,
        view => view?.ready && view.reports === 0);
      assert.deepEqual(await page(`(async () => {
        const card = document.body.appendChild(document.createElement('extension-dialog-card'));
        try {
          card.dialog = { dialogId: 'ordinary-lookalike', kind: 'select', title: '[Draft] Choose a color?',
            options: ['1. Blue (Recommended)', '2. Green', '3. Type something.'] };
          await card.updateComplete;
          const heading = card.shadowRoot.querySelector('h2');
          return { text: heading.textContent.trim(), weight: getComputedStyle(heading).fontWeight,
            first: card.shadowRoot.querySelector('.option-button').textContent.trim() };
        } finally { card.remove(); }
      })()`), { text: '[Draft] Choose a color?', weight: '650', first: '1. Blue (Recommended)' });
      openSocket();
      await waitForSocketCatchUp('Fresh Chat', firstRequest);
      const load = (await state()).loadedAt;
      const frame = { type: 'message.append', message: triageReport, seq: 1 };
      reviewTriageSaved = true;
      for (const socket of triageSockets.clients) socket.send(JSON.stringify(frame));
      await until('Chromium receives the triage frame', () => triageFrames.length, count => count === 1);
      assert.deepEqual(triageFrames[0], frame);
      await until('structured review triage renders inline without a reload', tableVisible, view => view?.ready && view.reports === 1 && view.hasDecision);
      assert.equal(reportSnapshots, 0, 'no snapshot may supply the report before live rendering');
      assert.equal((await state()).loadedAt, load);
      await applyFixtureGraphite(page);
      async function verifyQuestionnaireUserTheme(includeNested = true, accent = '#00baff') {
        return page(`(() => {
          const chat = document.querySelector('pi-web-app')?.shadowRoot?.querySelector('chat-view');
          const parts = [...(chat?.shadowRoot?.querySelectorAll('formatted-text') ?? [])];
          const visible = parts.filter(part => part.checkVisibility());
          const summaries = visible.filter(part => part.shadowRoot?.textContent.includes('What should we call it?'));
          const choices = visible.filter(part => part.shadowRoot?.textContent.includes('Choose a color?'));
          const text = summaries[0]?.shadowRoot?.textContent ?? '';
          const direct = choices[0]?.shadowRoot?.textContent ?? '';
          const swatch = document.createElement('span');
          swatch.style.backgroundColor = '#00baff30';
          swatch.style.color = '${accent}';
          document.body.append(swatch);
          const { backgroundColor: tint, color: edge } = getComputedStyle(swatch);
          swatch.remove();
          const prompt = chat?.shadowRoot?.querySelector('article[data-speaker="user"]');
          const userMenu = prompt?.querySelector('pi-message-actions-menu');
          if (!userMenu?.checkVisibility() || getComputedStyle(prompt).borderRightWidth !== '2px') return false;
          const promptBounds = prompt.getBoundingClientRect();
          const userMenuBounds = userMenu.getBoundingClientRect();
          const userTheme = [...choices, ...summaries].every(part => {
            const article = part.closest('article');
            const rendered = part.shadowRoot?.querySelector('p');
            const menu = article?.querySelector('pi-message-actions-menu');
            if (!rendered?.checkVisibility() || !menu?.checkVisibility()) return false;
            const bounds = article.getBoundingClientRect();
            const menuBounds = menu.getBoundingClientRect();
            const row = getComputedStyle(article);
            return Math.abs((menuBounds.left - bounds.left) - (userMenuBounds.left - promptBounds.left)) <= 1
              && Math.abs((bounds.bottom - menuBounds.bottom) - (promptBounds.bottom - userMenuBounds.bottom)) <= 1
              && getComputedStyle(rendered).textAlign === 'right'
              && row.backgroundColor === tint && row.borderRightColor === edge
              && row.borderRightWidth === getComputedStyle(prompt).borderRightWidth && row.borderLeftWidth === '0px';
          });
          return userTheme && choices.length === 1 && direct.includes('Automatic answer: Blue')
            && direct.includes('Choose any extras?') && direct.includes('No options selected')
            && (${includeNested} ? summaries.length === 1 && text.includes('Actual custom answer')
              && text.includes('Choose any tags?') && text.includes('No options selected') : summaries.length === 0)
            && !parts.some(part => /Type something|Cancelled fixture|Unsubmitted draft/.test(part.shadowRoot?.textContent ?? ''));
        })()`);
      }
      questionnaireHistory = await savedQuestionnaireFixture(saved);
      const messages = await questionnaireHistory();
      const nested = messages.find(message => message.customType === 'codeflare-questionnaire-result');
      assert.ok(nested, 'reopened transcript keeps the nested custom entry');
      const dialogs = `document.querySelector('pi-web-app').shadowRoot.querySelector('chat-view').shadowRoot`;
      const sendFrame = (type, seq, fields) => {
        for (const socket of triageSockets.clients) socket.send(JSON.stringify({ type, seq, ...fields }));
      };
      const closed = id => `[...(${dialogs}).querySelectorAll('extension-dialog-card')].find(card => card.outcome?.dialog.dialogId === ${JSON.stringify(id)})`;
      const openAndAnswer = async (id, seq, codeflareQuestionId) => {
        sendFrame('dialog.opened', seq, { dialog: { dialogId: id, kind: 'input', title: 'Choose a color?',
          placeholder: '1,3; custom answer', askedAt: created, runScoped: true, codeflareQuestionId } });
        await until('Chat opens ' + id, () => page(`Boolean((${dialogs}).querySelector('.open-dialog-card'))`), Boolean);
        sendFrame('dialog.closed', seq + 1, { dialogId: id, reason: 'answered', answer: 'Blue' });
        await until('Submitted input closes without a dismissal card: ' + id,
          () => page(`!(${dialogs}).querySelector('.open-dialog-card') && !(${closed(id)})`), Boolean);
      };
      await openAndAnswer('direct', 2, directDialogId);
      sendFrame('message.end', 4, { message: directQuestionnaire });
      await until('direct questionnaire uses the user theme from message.end before replay', () => verifyQuestionnaireUserTheme(false), Boolean);
      const replay = messages.find(message => message.toolCallId === directQuestionnaire.toolCallId);
      assert.ok(replay, 'reopened transcript keeps the direct result');
      const cancelled = messages.find(message => message.toolCallId === 'cancelled-questionnaire');
      assert.ok(cancelled, 'the wire fixture includes a cancelled result');
      sendFrame('message.end', 5, { message: cancelled });
      sendFrame('message.append', 6, { message: replay });
      await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
      try {
        await openAndAnswer('nested', 7, nestedDialogId);
        sendFrame('message.append', 9, { message: nested });
        await until('Reduced-motion nested answer appears without a dismissal card', async () =>
          await verifyQuestionnaireUserTheme() && await page(`!(${closed('nested')})`), Boolean);
      } finally {
        await send('Emulation.setEmulatedMedia', { features: [] });
      }
      await until('direct replay stays singular and the nested summary uses the user theme live', verifyQuestionnaireUserTheme, Boolean);
      assert.equal(reportSnapshots, 0, 'the live result was not supplied by a snapshot');
      const [previousSocket] = triageSockets.clients;
      const reloadRequest = startupEvents.length;
      await reload();
      await applyFixtureGraphite(page);
      await until('questionnaires retain the user theme once each after reload', verifyQuestionnaireUserTheme, Boolean);
      try {
        await page("document.documentElement.style.setProperty('--codeflare-prompt-focus', '#ff0000')");
        await until('questionnaires follow an accent change without another reload', () => verifyQuestionnaireUserTheme(true, '#ff0000'), Boolean);
      } finally {
        await page("document.documentElement.style.removeProperty('--codeflare-prompt-focus')");
      }
      await until('questionnaire history uses title, body, and supporting type', () => page(`(() => {
        const chat = document.querySelector('pi-web-app')?.shadowRoot?.querySelector('chat-view');
        const parts = [...(chat?.shadowRoot?.querySelectorAll('formatted-text') ?? [])];
        const summaries = parts.filter(part => part.checkVisibility()).map(part => part.shadowRoot?.querySelector('.enhanced-content'))
          .filter(body => body?.querySelector('p')?.checkVisibility() && ['Choose a color?', 'What should we call it?'].some(text => body.textContent.includes(text)));
        const matches = (el, weight, color) => {
          const style = el && getComputedStyle(el);
          return style?.fontSize === '14px' && style.fontWeight === weight && style.color === color;
        };
        return summaries.length === 2 && summaries.every(body => {
          const question = body.querySelector('p');
          const label = question?.querySelector('em');
          return matches(body.querySelector('h3'), '600', 'rgb(232, 232, 232)')
            && matches(question, '400', 'rgb(232, 232, 232)') && !body.querySelector('pre, code, strong')
            && ['Choose a color?', 'What should we call it?'].some(text => question.textContent.startsWith(text))
            && matches(label, '400', 'rgb(188, 188, 188)') && getComputedStyle(label).fontStyle === 'normal';
        });
      })()`), Boolean);
      await until('the committed triage report renders once after reconnect', tableVisible, view => view?.ready && view.reports === 1 && view.hasDecision);
      await waitForSocketCatchUp('Reloaded Chat', reloadRequest, previousSocket);
      // Pass the producer/store records through the actual live event decoder.
      const openCard = `(${dialogs}).querySelector('.open-dialog-card')?.shadowRoot`;
      let seq = 10;
      for (const kind of ['custom', 'multi']) {
        const dialog = questionnaireDialogs[kind];
        sendFrame('dialog.opened', seq++, { dialog });
        await until('the managed event preserves ' + kind + ' reference text', () => page(`(() => {
          const heading = (${openCard})?.querySelector('#extension-dialog-heading')?.textContent;
          const references = (${openCard})?.querySelector('.codeflare-question-references')?.textContent;
          return heading?.startsWith('[Draft]') && (${kind === 'multi'} ? !references : heading === '[Draft] Wähle einen Namen.')
            && (${kind === 'multi'} ? heading : references)?.includes('1. Weiter — jetzt — Keep [draft] (private).')
            && heading.includes(${JSON.stringify(multiInstruction)}) === ${kind === 'multi'}
            && !heading.includes(${JSON.stringify(localizedSuffix)}) && Boolean((${openCard})?.querySelector('.dialog-footer .countdown'));
        })()`), Boolean);
        if (kind === 'custom') {
          const field = `(${openCard})?.querySelector('input[name="dialog-answer"]')`;
          await page(`(() => {
            const input = ${field};
            input.focus();
            input.value = 'Amber';
            input.dispatchEvent(new Event('input', { bubbles: true }));
          })()`);
          const status = { ...questionnaireFixtureStatus(), isStreaming: true, pendingDialogs: undefined };
          sendFrame('status.update', seq++, { status });
          await until('the streaming update reaches the open question', () => page(`(${dialogs}).host.status?.isStreaming`), Boolean);
          assert.equal(await page(`(${field})?.value === 'Amber' && (${openCard}).activeElement === (${field})`), true,
            'A transient status without dialogs must not discard the focused draft');
        }
        sendFrame('dialog.closed', seq++, { dialogId: dialog.dialogId, reason: 'cancelled', codeflareBrowserCancelled: true });
        await until('the managed ' + kind + ' dialog closes', () => page(`!(${openCard}) && !(${dialogs}).querySelector('.closed-dialog-card')`), Boolean);
      }
      const verifyClosedStatus = async (label, open, close, summary) => {
        sendFrame('dialog.opened', seq++, { dialog: open.dialog });
        await until(label + ' opens', () => page(`Boolean(${openCard})`), Boolean);
        sendFrame('dialog.closed', seq++, close);
        const card = closed(open.dialog.dialogId);
        await until(label + ' shows the expected outcome', () => page(`!(${openCard}) && (${summary === undefined
          ? `!(${card})` : `(${card})?.shadowRoot?.textContent.includes(${JSON.stringify(summary)})`})`), Boolean);
        if (summary !== undefined) {
          await press(`Array.from((${card}).shadowRoot.querySelectorAll('button')).find(b => b.textContent.trim() === 'Dismiss')`);
          await until(label + ' is dismissed', () => page(`!(${card})`), Boolean);
        }
      };
      const settlements = questionnaireDialogs.closed;
      await verifyClosedStatus('Explicit managed Cancel', ...settlements.explicit);
      await verifyClosedStatus('Native timeout', ...settlements.timeout, 'No answer was given before the dialog timed out.');
      await verifyClosedStatus('Producer deadline', ...settlements.deadline, 'Dismissed without an answer.');
      const untagged = { ...settlements.explicit[0].dialog, dialogId: 'untagged-lookalike', kind: 'input',
        title: 'Ordinary input\n\nType your answer:', options: undefined, codeflareQuestionId: undefined, codeflareQuestionDisplay: undefined };
      await verifyClosedStatus('Untagged stock cancellation', { dialog: untagged },
        { dialogId: untagged.dialogId, reason: 'cancelled' }, 'Dismissed without an answer.');
      await verifyQuestionnaireHttpCancel();
      async function verifyQuestionnaireHttpCancel() {
        const title = 'HTTP Cancel fixture question';
        const draft = 'synthetic unsent HTTP Cancel draft';
        const answerRequestsBeforeCancel = questionnaireAnswerRequests;
        const service = createDialogService([], 0);
        Object.assign(service, { assertWritable() {}, sessionForStatusOrDialogClose: () => ({ sessionId: bound }),
          statusFromSession: questionnaireFixtureStatus });
        const previous = process.env.CODEFLARE_PI_WEB_DAEMON;
        process.env.CODEFLARE_PI_WEB_DAEMON = '1';
        try {
          const dialog = service.pendingExtensionDialogStore.open({ sessionId: bound, kind: 'input',
            title: '[cf-question:58131e15-5fde-4916-8075-858ed4c1a08a]' + title, runScoped: true });
          const confirmation = Promise.withResolvers();
          const test = questionnaireHttpCancel = { dialog, confirmation, requests: 0,
            cancel: () => service.cancelDialog({ sessionId: bound, cwd }, dialog.dialogId) };
          try {
            sendFrame('dialog.opened', seq++, { dialog });
            const input = `(${openCard})?.querySelector('input[name="dialog-answer"]')`;
            await until('managed HTTP Cancel form opens', () => page(`Boolean(${input})`), Boolean);
            await page(`(() => {
              const field = ${input};
              field.value = ${JSON.stringify(draft)};
              field.dispatchEvent(new Event('input', { bubbles: true }));
            })()`);
            await press(`Array.from((${openCard}).querySelectorAll('button')).find(b => b.textContent.trim() === 'Cancel')`);
            await until('Cancel sends the scoped HTTP request', () => test.requests, count => count === 1);
            assert.equal(test.error, undefined);
            assert.equal(await page(`(${input})?.value === ${JSON.stringify(draft)}`), true,
              'While confirmation is held the form still shows the draft');
            confirmation.resolve();
            await until('HTTP confirmation retires the question without a countdown',
              () => page(`!(${openCard}) && !(${closed(dialog.dialogId)})`), Boolean);
            assert.equal(test.requests, 1);
            assert.equal(test.error, undefined);
            assert.equal(questionnaireAnswerRequests, answerRequestsBeforeCancel, 'Cancel sends no answer POST');
            assert.equal(await page(`Array.from((${dialogs}).querySelectorAll('formatted-text')).some(part => {
              const text = part.shadowRoot?.textContent ?? part.textContent ?? '';
              return text.includes(${JSON.stringify(draft)})
                || (part.classList.contains('codeflare-questionnaire') && text.includes(${JSON.stringify(title)}));
            })`), false, 'The unsent draft is absent from the transcript and the cancelled question has no answer summary');
          } finally {
            confirmation.resolve();
            questionnaireHttpCancel = undefined;
          }
        } finally {
          if (previous === undefined) delete process.env.CODEFLARE_PI_WEB_DAEMON;
          else process.env.CODEFLARE_PI_WEB_DAEMON = previous;
        }
      }
      const dialog = questionnaireDialogs.select;
      sendFrame('dialog.opened', seq, { dialog });
      const firstOption = `(${openCard})?.querySelector('.option-button')`;
      await until('the managed event preserves preview content and cleans up the displayed option', () => page(`(() => {
        const heading = (${openCard})?.querySelector('#extension-dialog-heading')?.textContent;
        return heading?.includes('Weiter — jetzt preview') && heading.includes(${JSON.stringify(previewText)})
          && (${firstOption})?.textContent.trim() === '1. Weiter — jetzt — Keep [draft] (private).';
      })()`), Boolean);
      await press(firstOption);
      await until('the browser submits the unmodified offered option', () => questionnaireAnswers.length, count => count === 1);
      assert.deepEqual(questionnaireAnswers, [{ dialogId: dialog.dialogId, value: dialog.options[0] }]);
    } finally {
      reviewTriageFixture = false;
      openSocket();
      allowTriageJoin = undefined;
      reviewTriageSaved = false;
      questionnaireHistory = async () => [];
      for (const socket of triageSockets.clients) socket.terminate();
      await rm(saved, { recursive: true, force: true });
    }
  }

  async function verifyTranscriptSnapshotRecovery() {
    const writeOffset = sessionWrites.length;
    const statuses = () => snapshotReads.map(read => read.status);
    const ready = (id, previousLoad) => until('selected transcript is ready', () => page(`(() => {
      const chat = document.querySelector('pi-web-app')?.shadowRoot?.querySelector('chat-view');
      return performance.timeOrigin !== ${JSON.stringify(previousLoad ?? null)} && chat?.historyReady === true && chat.sessionId === ${JSON.stringify(id)};
    })()`), Boolean);
    const priorLoad = (await state()).loadedAt;
    snapshotFailures = [503];
    snapshotReads = [];
    await send('Page.navigate', { url: app(bound) });
    await ready(bound, priorLoad);
    assert.deepEqual(statuses().slice(0, 2), [503, 200]);

    const beforeReload = (await state()).loadedAt;
    recoveryThinkingFixture = true;
    snapshotFailures = Array(4).fill(503);
    snapshotReads = [];
    await send('Page.reload');
    await until('exhausted refresh shows manual recovery', notice, value => value?.loadedAt !== beforeReload
      && value?.visible && value.text.includes('Could not refresh messages.'), 10_000);
    assert.deepEqual(statuses(), [503, 503, 503, 503]);
    for (const [index, minimum] of [450, 1450, 2950].entries()) {
      assert.ok(snapshotReads[index + 1].at - snapshotReads[index].at >= minimum, 'snapshot retries back off');
    }
    assert.equal(await page(`(() => {
      const button = ${noticeSelector}?.shadowRoot?.querySelector('button');
      if (!button?.checkVisibility() || button.disabled || button.textContent.trim() !== 'Refresh messages') return false;
      button.click();
      return true;
    })()`), true);
    await until('manual refresh requests the same transcript', statuses, values => values.length >= 5);
    assert.deepEqual(statuses().slice(0, 5), [503, 503, 503, 503, 200]);
    await ready(bound);
    await until('recovered composer shows the selected model’s two-level thinking scale', () => page(`(() => {
      const gauge = document.querySelector('pi-web-app')?.shadowRoot?.querySelector('prompt-editor')?.shadowRoot
        ?.querySelector('.prompt-thinking-gauge');
      return gauge?.querySelectorAll('rect').length === 2 && gauge.querySelectorAll('.gauge-bar-active').length === 1;
    })()`), Boolean);
    recoveryThinkingFixture = false;

    // Hold the first retry timer only after this fixture serves a snapshot 503.
    // Release it after changing selection so CI scheduling cannot race the switch.
    const { identifier } = await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
      const fetchSnapshot = window.fetch;
      const schedule = window.setTimeout;
      let failedSnapshot = false;
      window.fetch = async (...args) => {
        const response = await fetchSnapshot(...args);
        if (response.status === 503 && new URL(response.url).pathname.endsWith('/transcript-snapshot')) {
          failedSnapshot = true;
        }
        return response;
      };
      window.setTimeout = (callback, ms, ...args) => {
        if (!failedSnapshot || ms !== 500) return schedule(callback, ms, ...args);
        window.fetch = fetchSnapshot;
        window.setTimeout = schedule;
        const timer = schedule(callback, 60_000, ...args);
        window.fixtureReleaseSnapshotRetry = () => { clearTimeout(timer); callback(...args); };
        return timer;
      };
    })()` });
    snapshotFailures = Array(4).fill(503);
    snapshotReads = [];
    try {
      await send('Page.reload');
      await until('old conversation retry is pending', () => page('typeof window.fixtureReleaseSnapshotRetry === "function"'), Boolean);
      assert.deepEqual(statuses(), [503]);
      const { loadedAt } = await state();
      await page(`(() => {
        history.pushState(null, '', ${JSON.stringify(app(savedPointer))});
        dispatchEvent(new PopStateEvent('popstate'));
      })()`);
      await ready(savedPointer);
      assert.equal((await state()).loadedAt, loadedAt, 'switch conversations without reloading the document');
      await page('window.fixtureReleaseSnapshotRetry()');
      await delay(500);
      assert.deepEqual(statuses(), [503], 'switching conversations stops retries against the old transcript');
    } finally {
      await send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
    }
    snapshotFailures = [];
    assert.deepEqual(sessionWrites.slice(writeOffset), [], 'snapshot recovery never submits session input');
  }

  async function verifyEmbeddedDiscovery(scenario) {
    const rejectEarly = scenario === 'rejected';
    const replaceRoute = scenario === 'replaced';
    const ambiguous = scenario === 'ambiguous';
    const offset = startupEvents.length;
    const reads = () => startupEvents.slice(offset);
    const snapshot = event => event.pathname === `${attachment}api/machines/local/sessions/${bound}/transcript-snapshot`;
    let release;
    const arrivals = [];
    startupDiscovery = { arrivals, reject: new Set(rejectEarly ? discoveryPaths.slice(1) : []),
      release: new Promise(resolve => { release = resolve; }) };
    try {
      const url = ambiguous ? `${app(bound)}&session=${savedKeyboard}`
        : replaceRoute ? `${app(savedKeyboard)}&cfWorkflow=2` : app(bound);
      const { errorText } = await send('Page.navigate', { url });
      assert.equal(errorText, undefined);
      // Block every response: no serial dependency, and no speculative transcript.
      if (ambiguous) await until('stock machine discovery', () => arrivals, paths => paths.includes('api/machines'));
      else await until('four concurrent embedded metadata reads', () => arrivals, paths =>
        discoveryPaths.every(path => paths.includes(path)));
      assert.equal(reads().some(event => event.requested && event.pathname.endsWith('/transcript-snapshot')), false);
      if (replaceRoute || ambiguous) await page(`history.replaceState({}, '', ${JSON.stringify(app(bound))})`);
      release();
      await waitCurrent('embedded discovery selects the bound conversation', bound);
      await until('bound transcript is ready', () => page(`(() => {
        const chat = document.querySelector('pi-web-app')?.shadowRoot
          ?.querySelector('main.chat-view > conversation-layout > chat-view');
        return chat?.historyReady === true && chat.sessionId === ${JSON.stringify(bound)};
      })()`), Boolean);
      const events = reads();
      const snapshotStart = events.findIndex(event => snapshot(event) && event.requested);
      assert.ok(snapshotStart >= 0, 'fetch the bound transcript');
      const beforeSnapshot = events.slice(0, snapshotStart);
      if (ambiguous) {
        const machineReady = beforeSnapshot.findIndex(event => event.pathname === attachment + 'api/machines' && event.finished);
        assert.ok(machineReady >= 0 && !beforeSnapshot.slice(0, machineReady).some(event => event.requested
          && discoveryPaths.slice(1).some(path => event.pathname === attachment + path)), 'duplicate session keeps stock ordering');
      }
      for (const path of discoveryPaths) {
        const metadata = beforeSnapshot.filter(event => event.pathname === attachment + path);
        const retry = (rejectEarly || replaceRoute) && path !== 'api/machines';
        assert.equal(metadata.filter(event => event.requested).length, retry ? 2 : 1, path);
        assert.deepEqual(metadata.flatMap(event => event.status === undefined ? [] : [event.status]),
          retry ? [rejectEarly ? 503 : 200, 200] : [200], path);
      }
      assert.equal(beforeSnapshot.some(event => event.requested && event.pathname.endsWith('/transcript-snapshot')), false);
      return reads;
    } finally {
      release();
      startupDiscovery = undefined;
    }
  }

  async function refreshAfterBrowserResume() {
    // Run the stock resume refresh to completion without depending on focus timing.
    await page(`document.querySelector('pi-web-app').refreshAfterBrowserResume()`);
    await afterRender();
  }

  async function invalidateTerminal() {
    await page(`(async () => {
      const app = document.querySelector('pi-web-app');
      const terminal = app.plugins.getApplicationPanels().find(panel => panel.localId === 'workspace.terminal');
      if (!terminal) throw Error('Terminal panel is unavailable');
      // The stock badge pauses in hidden documents; explicit invalidation does not.
      Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      try { await app.invalidateWorkspacePanels(terminal.id); }
      finally { Reflect.deleteProperty(document, 'hidden'); }
    })()`);
  }

}

async function applyFixtureGraphite(page) {
  await page(`(() => {
    const theme = new CSSStyleSheet();
    theme.replaceSync(${JSON.stringify(palette)});
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, theme];
  })()`);
}

// Exercise the pinned editor without submitting a model turn.
async function verifyVibeMobileEnter(page, send, coarse = true) {
  const binding = await transform(await readFile(new URL('../../web-ui/src/lib/vibe-enter.ts', import.meta.url), 'utf8'),
    { loader: 'ts', format: 'iife', globalName: 'vibe' });
  try {
    await send('Emulation.setTouchEmulationEnabled', { enabled: coarse });
    await page(`(async () => {
      ${binding.code}
      if (matchMedia('(pointer: coarse)').matches !== ${coarse}) throw Error('Wrong primary pointer for Vibe Enter');
      const shell = document.querySelector('pi-web-app').shadowRoot;
      const composer = shell.querySelector('prompt-editor');
      const content = composer.view.contentDOM;
      const messages = [];
      const original = composer.onSend;
      const key = (key, options = {}) => content.dispatchEvent(new KeyboardEvent('keydown', {
        bubbles: true, cancelable: true, key, code: key, keyCode: key === 'Enter' ? 13 : 16, ...options,
      }));
      let restore;
      try {
        composer.onSend = text => messages.push(text);
        restore = vibe.bindVibeEnter(shell, false);
        composer.replaceText('draft');
        key('Enter');
        if (messages.length || composer.view.state.doc.lines !== 2) throw Error('Mobile Enter should start a new line by default');
        restore();
        restore = vibe.bindVibeEnter(shell, true);
        composer.replaceText('composing');
        key('Enter', { isComposing: true });
        if (messages.length) throw Error('Composition must not send the draft');
        composer.replaceText('message');
        composer.disabled = true;
        key('Enter');
        composer.disabled = false;
        if (messages.length || composer.view.state.doc.toString() !== 'message') throw Error('Disabled Enter changed the draft');
        key('Shift', { shiftKey: true });
        key('Enter', { shiftKey: true });
        if (messages.length || composer.view.state.doc.lines !== 2) throw Error('Explicit Shift+Enter must insert a line');
        key('Enter');
        if (messages.length !== 1 || messages[0] !== 'message') throw Error('Mobile Enter must send the draft once');
        restore();
        restore = vibe.bindVibeEnter(shell, false);
        composer.replaceText('next');
        key('Enter');
        if (messages.length !== 1 || composer.view.state.doc.lines !== 2) throw Error('Turning off must restore multiline input');
        composer.shadowRoot.querySelector('.send-button').click();
        if (messages.length !== 2 || messages[1] !== 'next') throw Error('The Send button must remain available');
      } finally {
        restore?.();
        composer.disabled = false;
        composer.onSend = original;
        composer.replaceText('');
        await composer.updateComplete;
      }
    })()`);
  } finally { await send('Emulation.setTouchEmulationEnabled', { enabled: false }); }
}

async function verifyVibeComposerHint(page, send, until) {
  const host = "document.querySelector('pi-web-app')?.shadowRoot?.querySelector('prompt-editor')";
  const emptyContent = `${host}?.shadowRoot?.querySelector('.cm-content[data-empty]')`;
  const narrowPane = `(${host}).style.setProperty('inline-size', '320px')`;
  new Script(narrowPane, { filename: 'vibe-narrow-pane.fixture.js' });
  const hint = 'What would you like to do? Use / for commands, @ for files and # for models...';
  const probe = () => page(`(() => {
    const editor = ${host};
    const content = ${emptyContent};
    if (!content) return null;
    const style = getComputedStyle(content, '::before');
    const copy = style.content.slice(1, -1);
    const width = parseFloat(style.width);
    const height = parseFloat(style.height);
    const probe = document.body.appendChild(document.createElement('span'));
    Object.assign(probe.style, { position: 'fixed', visibility: 'hidden', display: 'block', width: style.width,
      font: style.font, lineHeight: style.lineHeight, letterSpacing: style.letterSpacing,
      whiteSpace: style.whiteSpace, overflowWrap: style.overflowWrap });
    probe.textContent = copy;
    const neededHeight = probe.getBoundingClientRect().height;
    const textOverflows = probe.scrollWidth > probe.clientWidth;
    probe.remove();
    const contentStyle = getComputedStyle(content);
    const availableHeight = content.clientHeight - parseFloat(contentStyle.paddingTop) - parseFloat(contentStyle.paddingBottom);
    const scroller = content.closest('.cm-scroller');
    const scrollBounds = scroller.getBoundingClientRect();
    const top = scrollBounds.top + scroller.clientTop;
    const left = scrollBounds.left + scroller.clientLeft;
    const editorBounds = content.closest('.cm-editor').getBoundingClientRect();
    const clip = [Math.max(left, editorBounds.left), Math.max(top, editorBounds.top),
      Math.min(left + scroller.clientWidth, editorBounds.right), Math.min(top + scroller.clientHeight, editorBounds.bottom)];
    const attach = editor.shadowRoot.querySelector('[data-composer-action="attach"]').getBoundingClientRect();
    const bounds = content.getBoundingClientRect();
    return { copy, accessibleHint: content.getAttribute('aria-placeholder'), name: content.getAttribute('aria-label'),
      family: contentStyle.fontFamily, size: style.fontSize, weight: style.fontWeight, color: style.color, clamp: style.webkitLineClamp,
      visible: content.checkVisibility() && style.visibility === 'visible' && style.display !== 'none'
        && style.opacity !== '0',
      width, height, neededHeight, textOverflows, availableHeight, clip, atRest: scroller.scrollTop === 0 && scroller.scrollLeft === 0,
      attachLeft: attach.left, contentOrigin: [bounds.left, bounds.top], lineHeight: parseFloat(contentStyle.lineHeight),
      paneWidth: editor.getBoundingClientRect().width, viewportWidth: innerWidth };
  })()`);
  // DOM exposes a layout box for generated content that page JavaScript cannot query.
  async function hintBounds(contentOrigin) {
    const { result } = await send('Runtime.evaluate', { expression: emptyContent });
    assert.ok(result.objectId, 'Locate the empty composer for its rendered hint box');
    try {
      const { node } = await send('DOM.describeNode', { objectId: result.objectId, depth: 1 });
      const hint = node.pseudoElements?.find(pseudo => pseudo.pseudoType === 'before');
      assert.ok(hint, 'The empty composer must have a rendered hint pseudo-element');
      const { model: contentModel } = await send('DOM.getBoxModel', { objectId: result.objectId });
      const { model: hintModel } = await send('DOM.getBoxModel', { backendNodeId: hint.backendNodeId });
      // Convert the protocol quad to the same viewport coordinates as the clipping rect.
      const box = hintModel.border.map((value, i) => value - contentModel.border[i % 2] + contentOrigin[i % 2]);
      return [Math.min(box[0], box[2], box[4], box[6]), Math.min(box[1], box[3], box[5], box[7]),
        Math.max(box[0], box[2], box[4], box[6]), Math.max(box[1], box[3], box[5], box[7])];
    } finally { await send('Runtime.releaseObject', { objectId: result.objectId }); }
  }
  async function checkHint(label) {
    const result = await until(label + ': branded placeholder', probe, value => value?.accessibleHint === hint);
    assert.deepEqual([result.copy, result.accessibleHint, result.name], [hint, hint, 'Message Codeflare'], label + ': visible and accessible copy');
    assert.match(result.family, /JetBrains Mono/, label + ': composer uses the shared font');
    assert.deepEqual([result.size, result.weight, result.color], ['14px', '400', 'rgb(146, 146, 146)'], label + ': dim regular 14px type');
    const bounds = await hintBounds(result.contentOrigin);
    assert.ok(!result.textOverflows, label + ': the full hint text must fit horizontally');
    assert.ok(result.visible && result.atRest && result.clamp === 'none' && result.width > 0
      && result.height >= result.neededHeight - 1 && result.height <= result.availableHeight + 1
      && bounds.every((edge, i) => i < 2 ? edge >= result.clip[i] - 1 : edge <= result.clip[i] + 1)
      && bounds[2] <= result.attachLeft + 1, label + ': full hint fits inside the editor without clipping '
      + JSON.stringify({ ...result, bounds }));
    return { ...result, bounds };
  }
  async function checkNarrowCaret() {
    await send('Emulation.setFocusEmulationEnabled', { enabled: true });
    try {
      await page(`(${host}).focusInput()`);
      const focused = await checkHint('Focused narrow composer');
      const [left, top, right, bottom] = focused.clip;
      const [hintLeft, hintTop] = focused.bounds;
      await until('Visible caret on the first hint line', () => page(`(() => {
        const editor = ${host};
        const content = ${emptyContent};
        const cursor = editor.shadowRoot.querySelector('.cm-cursor-primary');
        if (editor.shadowRoot.activeElement !== content || !cursor?.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return null;
        const style = getComputedStyle(cursor);
        if (parseFloat(style.borderLeftWidth) <= 0 || style.borderLeftColor === 'rgba(0, 0, 0, 0)') return null;
        const { left, top, right, bottom, height } = cursor.getBoundingClientRect();
        return { left, top, right, bottom, height };
      })()`), caret => caret?.height > 0 && caret.left >= left - 1 && caret.right <= right + 1
        && caret.top >= top - 1 && caret.bottom <= bottom + 1 && Math.abs(caret.left - hintLeft) <= 2
        && caret.top >= hintTop - 2 && caret.bottom <= hintTop + focused.lineHeight + 2);
      await send('Input.insertText', { text: 'x' });
      await until('First typed character replaces the hint', () => page(`(() => {
        const content = (${host}).shadowRoot.querySelector('.cm-content:not([data-empty])');
        const line = content?.querySelector('.cm-line');
        return line?.checkVisibility() && line.textContent === 'x'
          && ['none', 'normal'].includes(getComputedStyle(content, '::before').content);
      })()`), Boolean);
      const backspace = { key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 };
      await send('Input.dispatchKeyEvent', { ...backspace, type: 'keyDown' });
      await send('Input.dispatchKeyEvent', { ...backspace, type: 'keyUp' });
      await checkHint('Narrow hint returns after clearing the draft');
    } finally {
      await page(`(${host}).shadowRoot.activeElement?.blur()`);
      await send('Emulation.setFocusEmulationEnabled', { enabled: false });
    }
  }
  // Computed outline styles alone cannot show whether the attachment button
  // paints over the accent. Sample both shared edges in the rendered image.
  async function checkAttachmentAccent() {
    const sample = await until('Composer and attachment share the lower corner', () => page(`(() => {
      const root = (${host})?.shadowRoot;
      const prompt = root?.querySelector('.markdown-editor');
      const attach = root?.querySelector('[data-composer-action="attach"]');
      if (!prompt?.checkVisibility() || !attach?.checkVisibility()) return null;
      const box = prompt.getBoundingClientRect(), button = attach.getBoundingClientRect();
      if (Math.abs(box.right - button.right) > 0.25 || Math.abs(box.bottom - button.bottom) > 0.25) return null;
      return { x: Math.round(box.right + scrollX) - 8, y: Math.round(box.bottom + scrollY) - 8 };
    })()`), Boolean);
    await page(`(${host}).style.setProperty('--codeflare-prompt-focus', '#00baff')`);
    try {
      const { data } = await send('Page.captureScreenshot', { format: 'png', clip: { ...sample, width: 8, height: 8, scale: 1 } });
      const colors = await page(`(async () => {
        const image = new Image();
        image.src = 'data:image/png;base64,${data}';
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 8;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(image, 0, 0);
        return [[7, 3], [3, 7]].map(([x, y]) => [...ctx.getImageData(x, y, 1, 1).data]);
      })()`);
      assert.deepEqual(colors, [[0, 186, 255, 255], [0, 186, 255, 255]],
        'The composer accent must paint above the attachment border on both shared edges');
    } finally {
      await page(`(${host}).style.removeProperty('--codeflare-prompt-focus')`);
    }
  }
  await checkHint('Vibe composer');
  assert.equal(await page(`(() => {
    const style = getComputedStyle(document.documentElement);
    return ['--codeflare-chrome-ready', '--codeflare-fonts-ready'].every(key => style.getPropertyValue(key).trim() === '1')
      && !performance.getEntriesByType('resource').some(({ name }) => /codeflare-chrome\\/(status-bars|transcript-intent)\\.js/.test(name));
  })()`), true, 'the scoped plugin styles and local fonts apply without secondary JS fetches');
  assert.equal(await page(`(() => {
    const content = ${emptyContent};
    const size = getComputedStyle(content).fontSize;
    try {
      for (const [id, family] of [['system', 'system-ui'], ['source-sans-3', 'Source Sans 3']]) {
        document.documentElement.dataset.brandFont = id;
        const branded = getComputedStyle(content);
        if (!branded.fontFamily.includes(family) || branded.fontSize !== size) return false;
      }
      return true;
    } finally { delete document.documentElement.dataset.brandFont; }
  })()`), true, 'the embedded composer follows branding at its existing text size');
  try {
    for (const width of [320, 361]) {
      await send('Emulation.setDeviceMetricsOverride', { width, height: 844, deviceScaleFactor: 1, mobile: false });
      const result = await checkHint(width + 'px phone');
      assert.equal(result.viewportWidth, width);
      assert.ok(result.paneWidth <= width);
    }
    await verifyVibeMobileEnter(page, send);
    await send('Emulation.setDeviceMetricsOverride', { width: 1080, height: 844, deviceScaleFactor: 1, mobile: false });
    // A tablet trackpad selects the fine-pointer binding at the same width.
    await verifyVibeMobileEnter(page, send);
    await verifyVibeMobileEnter(page, send, false);
    await checkAttachmentAccent();
    await page(narrowPane);
    const result = await checkHint('Narrow pane in a wide viewport');
    assert.equal(result.viewportWidth, 1080);
    assert.ok(Math.abs(result.paneWidth - 320) <= 1);
    await checkNarrowCaret();
  } finally {
    await page(`(${host}).style.removeProperty('inline-size')`);
    await send('Emulation.clearDeviceMetricsOverride');
  }
}

// REQ-ENTERPRISE-082: use the stock dialog and the real selection/default UI.
async function verifyGatewayModelLabels(page, until) {
  const app = "document.querySelector('pi-web-app')?.shadowRoot";
  const dialog = `${app}?.querySelector('model-picker')?.shadowRoot`;
  const button = `${app}?.querySelector('prompt-editor')?.shadowRoot?.querySelector('.select-model:not(:disabled)')`;
  await until('model picker control', () => page(`Boolean(${button})`), Boolean);
  await page(`${button}.click()`);
  const rows = () => page(`Array.from(${dialog}?.querySelectorAll('.options button.ui-selection-option > span') ?? [], element => element.textContent.trim())`);
  const expected = ['Native Route - Approved native model', 'Dynamic Route - Approved dynamic route'];
  assert.deepEqual(await until('enabled model rows', rows, value => value?.length === 2), expected);
  await page(`Array.from(${dialog}.querySelectorAll('button')).find(button => button.textContent.trim() === 'All models').click()`);
  assert.deepEqual(await until('all model rows', () => page(`Array.from(${dialog}?.querySelectorAll('.catalog-row .membership > span') ?? [], element => element.textContent.trim())`), value => value?.length === 2), expected);
  await page(`(() => {
    const root = ${dialog};
    const input = root.querySelector('input.search');
    input.value = 'Approved dynamic';
    input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  })()`);
  await until('search by configured route name', () => page(`Array.from(${dialog}?.querySelectorAll('.catalog-row') ?? [], row => row.getAttribute('data-model-value'))`),
    value => value?.length === 1 && value[0] === 'codeflare-gateway/dynamic-0002');
  await page(`${dialog}.querySelector('.catalog-row .default-pin').click()`);
  await until('save original gateway default ID', () => modelWrites[0], Boolean);
  await page(`(() => {
    const root = ${dialog};
    const input = root.querySelector('input.search');
    input.value = '';
    input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    Array.from(root.querySelectorAll('button')).find(button => button.textContent.trim() === 'Enabled').click();
  })()`);
  await until('enabled options restored', rows, value => value?.length === 2);
  await page(`Array.from(${dialog}.querySelectorAll('.options button.ui-selection-option')).find(button => button.textContent.includes('Approved native model')).click()`);
  await until('select original gateway model ID', () => modelWrites[1], Boolean);
  await until('composer shows selected gateway name', () => page(`${button}?.textContent?.trim()`),
    value => value?.includes('Native Route - Approved native model') && !value.includes('cf-native-0001'));
  const accessible = await page(`({ label: ${button}.getAttribute('aria-label'), title: ${button}.title })`);
  assert.equal(accessible.label, `codeflare-gateway/${expected[0]}`);
  assert.ok(accessible.title.endsWith(accessible.label) && !accessible.title.includes('cf-native-0001'));
  assert.deepEqual(modelWrites, [
    { kind: 'defaults', provider: 'codeflare-gateway', modelId: 'dynamic-0002' },
    { kind: 'model', provider: 'codeflare-gateway', modelId: 'cf-native-0001' },
  ]);
}

server.on('upgrade', (req, socket, head) => {
  if ((!reviewTriageFixture && !privateHistoryFixture) || new URL(req.url, 'http://fixture').pathname !== `${attachment}api/machines/local/sessions/${bound}/events`) {
    socket.destroy();
    return;
  }
  void (allowTriageJoin ?? Promise.resolve()).then(() => {
    if ((!reviewTriageFixture && !privateHistoryFixture) || socket.destroyed) { socket.destroy(); return; }
    triageSockets.handleUpgrade(req, socket, head, () => { if (privateHistoryFixture) privateSocketJoined = true; });
  });
});

const profile = await mkdtemp(join(tmpdir(), 'pi-web-system-rows-'));
let browser;
let browserClosed;
let browserFailure;
let stderr = '';
const progress = { step: 'browser startup and initial navigation' };
const diagnostics = () => `document requests=${fixtureStartup.documentRequests}, modules requested=${fixtureStartup.moduleRequests}, modules served=${servedModules}; `
  + `interaction step=${progress.step}, pending wait=${progress.waitingFor ?? 'none'}, last wait=${progress.lastWait ?? 'none'}, `
  + `pending DevTools methods=${progress.pendingMethods?.().join(', ') || 'none'}; Chromium stderr: ${stderr.trim()}`;
async function closeBrowser() {
  if (!browser?.pid) return false;
  try { process.kill(-browser.pid, 'SIGKILL'); }
  catch (error) {
    if (error.code !== 'ESRCH') {
      process.exitCode = 1;
      console.error('Unable to terminate Chromium process group:', error.code);
      return false;
    }
  }
  let cleanupDeadline;
  try {
    const closed = await Promise.race([
      browserClosed,
      new Promise(resolve => { cleanupDeadline = setTimeout(resolve, 2000); }),
    ]);
    return Boolean(closed);
  } finally {
    clearTimeout(cleanupDeadline);
    browser.stderr.destroy();
    browser.unref();
    browser = undefined;
  }
}
try {
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const runPhase = async (label, run, budgetMs = 40_000) => {
    let deadline, startedAt, arm;
    let remaining = budgetMs;
    const watchdog = new Promise((_, reject) => {
      arm = () => {
        startedAt = performance.now();
        deadline = setTimeout(() => reject(new FixtureTimeout(`Timed out waiting for ${label}; ${diagnostics()}`)), remaining);
      };
      arm();
    });
    const runSeparately = async (name, check, budget) => {
      // Preserve the remaining interaction budget while the separate phase runs.
      clearTimeout(deadline);
      remaining -= performance.now() - startedAt;
      await runPhase(name, check, budget);
      arm();
    };
    try {
      return await Promise.race([browserFailure, watchdog, run(runSeparately)]);
    } finally {
      clearTimeout(deadline);
    }
  };
  await startStockFixture(async attempt => {
    stderr = '';
    browser = spawn(process.env.CI_CHROMIUM_EXECUTABLE, [
      '--headless', '--no-sandbox', '--disable-background-networking', '--no-first-run',
      '--window-size=1440,1000', '--remote-debugging-pipe', `--user-data-dir=${join(profile, String(attempt))}`, `${origin}/`,
    ], { detached: true, stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] });
    browser.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-2400); });
    browserClosed = new Promise(resolve => browser.once('close', (code, signal) => resolve({ code, signal })));
    browserFailure = Promise.race([
      browserClosed.then(({ code, signal }) => {
        throw Error(`Chromium exited before the fixtures completed (${code ?? signal}); ${diagnostics()}`);
      }),
      new Promise((_, reject) => {
        browser.once('error', reject);
        // Keep listeners through teardown: killing Chromium can reset its pipes
        // after the phase has already failed. Never replace that first failure.
        for (const pipe of browser.stdio.slice(2)) {
          pipe.on('error', cause => reject(Error(`Chromium pipe failed; ${diagnostics()}`, { cause })));
        }
      }),
    ]);
    // Dismissal is last in both modes. Preserve failures reported before it starts.
    const earlyResult = await runPhase('stock SYSTEM row fixture', () =>
      Promise.race([browserResult, dismissalStarted.promise]));
    const result = earlyResult ?? await runPhase('questionnaire dismissal', () => browserResult, 16_000);
    if (result.startsWith('fail:')) throw new Error(result);
    if (qualifying) completed.push(...JSON.parse(result));
    else assert.equal(result, 'pass', 'stock SYSTEM row fixture');
  }, closeBrowser, fixtureStartup);
  if (!qualifying) console.log('Stock Chat hides selected transcript, navigation and composer controls and keeps the remaining controls usable');
  await runPhase('stock browser interaction checks', runSeparately =>
    verifyStockTranscriptControls(browser, origin, progress, runSeparately));
  if (qualifying) await reportQualification(completed);
  else console.log('Stock Chat sends scoped transcript intents for trusted + and history activation, never for passive navigation');
} catch (error) {
  console.error(`Browser phase: ${progress.step}`);
  throw error;
} finally {
  await closeBrowser();
  for (const socket of triageSockets.clients) socket.terminate();
  triageSockets.close();
  server.close();
  await rm(profile, { recursive: true, force: true });
}
