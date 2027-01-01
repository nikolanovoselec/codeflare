import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { clientFragment } from '../__fixtures__/pi-web-patches.mjs';

const local = new URL('../../preseed/agents/pi/node_modules/linkedom/esm/index.js', import.meta.url);
const { parseHTML } = await import(existsSync(local) ? local.href : '/opt/codeflare/pi-agent/npm/node_modules/linkedom/esm/index.js');
const location = new URL('https://example.test/api/pi-web/chat/g/7/a/00000000-0000-4000-8000-000000000001/');
const preview = new URL('api/machines/local/projects/one/workspaces/two/file/preview?path=image.png', location).href;

test('REQ-ENTERPRISE-324: Gateway names reach both picker tabs and the accessible composer without changing route keys', () => {
  const picker = clientFragment([
    'function mw(e){return`${e.provider}/${e.id}`}',
    'new class {',
    'enabled(e){let t=this.selectedValue,n=e.provider??``,r=e.id??``,i=`${n}/${r}`;return{value:i,get label(){return i===t?S.t(`currentModel`,{model:r}):r},description:n}}',
    'all(e){let n=mw(e);return l`<span>${n===this.selectedValue?S.t(`currentModel`,{model:e.id}):e.id}</span>${this.renderDefaultPin(n,e.name??e.id,e.enabled)}`}',
    'renderDefaultPin(value,label){return {value,label}}',
    'status(e){let t=e.model?.id??mC.t(`noModel`),n=e.model?.provider??``,r=n===``?t:`${n}/${t}`;return l`<button data-composer-action="model" aria-label=${r} title=${`${mC.t(`selectModel`)}: ${r}`}><bdi>${t}</bdi></button>`}',
    '}',
  ].join('\n'), { l: (_, ...values) => values, S: { t: (_, { model }) => `Current: ${model}` }, mC: { t: key => key } });
  for (const [provider, name] of [['codeflare-gateway', 'Native Route - Safe'], ['codeflare-gateway', 'Dynamic Route - Public'],
    ['codeflare-gateway', ''], ['another', 'Other name']]) {
    const model = { provider, id: 'opaque-42', name, enabled: true };
    const value = `${provider}/${model.id}`;
    const label = provider === 'codeflare-gateway' && name || model.id;
    for (const selected of [true, false]) {
      picker.selectedValue = selected ? value : undefined;
      const enabled = picker.enabled(model);
      const [catalog, pin] = picker.all(model);
      assert.equal(enabled.value, value);
      assert.equal(pin.value, value);
      assert.equal(pin.label, provider === 'codeflare-gateway' ? label : name);
      assert.equal(enabled.label, selected ? `Current: ${label}` : label);
      assert.equal(catalog, enabled.label);
    }
    assert.deepEqual(picker.status({ model }), [`${provider}/${label}`, `selectModel: ${provider}/${label}`, label]);
  }
  assert.deepEqual(picker.status({}), ['noModel', 'selectModel: noModel', 'noModel']);
});

test('REQ-AGENT-305 AC6: Files Open is scoped, opens only an image and keeps the preview when a tab is blocked', () => {
  const { document } = parseHTML('<html><head></head><body></body></html>');
  const popup = { opener: {}, document };
  let blocked = false, gallery;
  const context = {
    location, URL, window: { open: () => blocked ? null : popup },
    document: { createElement: () => ({ show(items) { gallery = items; } }) },
    // Collect the rendered button's click handler, not the markup.
    S: (_, ...values) => values.flat(Infinity).find(value => typeof value === 'function'),
  };
  const viewer = clientFragment([
    'new class { text={messages:{t:key=>key}}; renderRoot={prepend(){}};',
    'renderViewerHeader(e,t,n){let r=e.path,a=t;Object.assign({},{download:!0});return S`',
    '      <div class="viewer-header">${n?S`',
    '            <a',
    '              class="viewer-action">Open</a>`:null}</div>`}}',
  ].join('\n'), context, true);
  const action = url => viewer.renderViewerHeader({ path: '<test>.png', mediaType: 'image' }, url, true);
  for (const unsafe of [preview.replace('example.test', 'other.test'), preview.replace('/g/7/', '/g/8/'), preview + '&download=1']) {
    assert.equal(action(unsafe), undefined);
  }
  action(preview)();
  assert.equal(popup.opener, null);
  assert.equal(document.body.children.length, 1);
  assert.equal(document.body.querySelector('img').src, preview);
  assert.equal(document.body.querySelector('img').referrerPolicy, 'no-referrer');
  blocked = true;
  action(preview)();
  assert.equal(gallery[0].src, preview);
});

test('Navigation diagnostics preserve the original failure, omit private data and throttle duplicate reports', async () => {
  const reports = [];
  const error = new Error('private value', { cause: new TypeError('Failed to fetch') });
  let recovering = false;
  const port = clientFragment('var bf={load:e=>v(_f(e),vf,{cache:`no-store`})};bf', {
    location, TypeError, AbortSignal, crypto, _f: path => path, vf: {},
    v: async () => { if (!recovering) throw error; return 'ready'; },
    fetch: async (url, init) => { reports.push([url, JSON.parse(init.body)]); throw Error('diagnostic offline'); },
  });
  for (let i = 0; i < 2; i++) await assert.rejects(port.load('/private'), actual => actual === error);
  assert.equal(reports.length, 1);
  assert.equal(reports[0][0], location.pathname + '_diagnostic');
  assert.deepEqual(Object.keys(reports[0][1]).sort(), ['operation', 'requestId']);
  assert.equal(reports[0][1].operation, 'navigation-load');
  assert.match(reports[0][1].requestId, /^[0-9a-f-]{36}$/);
  recovering = true;
  assert.equal(await port.load('/private'), 'ready');
});

test('First interrupted snapshot signals readiness on recovery, not failure, stale selection or later refresh', () => {
  let current = false, state = { conversationSync: 'interrupted' };
  const ready = [];
  const commit = clientFragment([
    '(function(e){let t=1,o=7,i,s;',
    'this.transcripts.historyRevision(t)===o&&this.isCurrentRefreshTarget(e)&&(this.setState({conversationSync:this.sessionConnectionOpen?`checked`:`stale`,conversationRefreshedAt:Date.now()}),i?.(s),this.initialSnapshotReady?.selectionSeq===e.selectionSeq&&this.initialSnapshotReady.complete())',
    '})',
  ].join('\n'), { location });
  const view = { getState: () => state, setState: next => { state = next; }, transcripts: { historyRevision: () => 7 },
    isCurrentRefreshTarget: () => current, sessionConnectionOpen: true, refreshAvailableThinkingLevels() {},
    onSelectedSessionReady: result => ready.push(result.session) };
  const refresh = () => commit.call(view, { machineId: 'local', session: 'selected', selectionSeq: 2 });
  refresh();
  assert.deepEqual(ready, []);
  assert.equal(state.conversationSync, 'interrupted');
  current = true;
  refresh(); refresh();
  assert.deepEqual(ready, ['selected']);
  assert.equal(state.conversationSync, 'checked');
});

test('REQ-AGENT-287 AC1: retained empty history compacts from the readiness signal alone after polling ends', async () => {
  const { runInNewContext } = await import('node:vm');
  const { fixtureEsbuild } = await import('../__fixtures__/pi-esbuild.mjs');
  const source = readFileSync(new URL('../../web-ui/src/components/PiWebChat.tsx', import.meta.url), 'utf8');
  const { code } = fixtureEsbuild().esbuild.transformSync(source, { loader: 'tsx', format: 'cjs' });
  const { document, Event, MutationObserver } = parseHTML('<html><body><pi-web-app></pi-web-app></body></html>');
  const app = document.querySelector('pi-web-app');
  const shell = app.attachShadow({ mode: 'open' });
  shell.innerHTML = '<main class="chat-view"><conversation-layout><chat-view></chat-view><div slot="composer"></div><div slot="status"></div></conversation-layout></main>';
  const frame = { contentDocument: document, isConnected: true, getBoundingClientRect: () => ({ height: 560, width: 360 }) };
  const chat = Object.assign(shell.querySelector('chat-view'), { historyReady: false, messages: [], messageTotal: 0,
    getBoundingClientRect: () => ({ height: 400 }) });
  for (const [slot, size] of [['composer', 100], ['status', 20]]) {
    Object.defineProperty(shell.querySelector(`[slot="${slot}"]`), 'offsetHeight', { value: size });
  }
  let tick, height;
  const module = { exports: {} };
  runInNewContext(code, {
    module, require: () => ({}), document, MutationObserver, queueMicrotask,
    setInterval(fn) { tick = fn; }, clearInterval() { tick = undefined; }, getComputedStyle: () => ({}),
  });
  const watch = module.exports.watchCompactHistory(frame, document, app, {
    keyboardInset: () => 0, todoNeedsSpace: () => false, compact(size) { height = size; },
  });
  for (let i = 0; i < 50 && tick; i++) tick();
  assert.equal(tick, undefined);
  assert.equal(height, undefined);
  const notify = () => document.dispatchEvent(new Event('codeflare-transcript-readiness'));
  notify();
  assert.equal(height, undefined, 'the signal alone cannot assert readiness');
  chat.historyReady = true;
  notify();
  assert.equal(height, 160);
  watch.dispose();
  chat.historyReady = false;
  notify();
  assert.equal(height, 160, 'retired listeners do not change layout');
});

test('REQ-AGENT-305 AC6: registered Files styling keeps Open actionable and readable', () => {
  const { document } = parseHTML('<html><body><pi-web-files-viewer><button class="viewer-action">Open</button></pi-web-files-viewer></body></html>');
  const style = document.createElement('style');
  style.textContent = readFileSync(new URL('../../image/pi-web/codeflare-chrome/browser/footer.css', import.meta.url), 'utf8');
  const open = document.querySelector('button');
  const applied = {};
  for (const rule of style.sheet.cssRules) {
    if (!rule.selectorText?.startsWith(':host(pi-web-files-viewer) ')) continue;
    if (open.matches(rule.selectorText.replace(':host(pi-web-files-viewer)', 'pi-web-files-viewer'))) Object.assign(applied, rule.style);
  }
  assert.equal(applied.cursor, 'pointer');
  assert.equal(applied['font-family'], 'inherit');
});

test('REQ-AGENT-315: transient snapshot reconnect stays bounded and cannot follow an obsolete selection', async () => {
  const delays = [];
  let selected = true, switchDuringDelay = false;
  const retry = clientFragment([
    'var ng=[500,1500,3e3];async function rg(e,t){if(!t())return;let n=0;for(;;){let r;try{r=await e()}catch(e){if(!t())return;let r=ng[n];if(!(e instanceof ie)||r===void 0)throw e;if(await new Promise(e=>{setTimeout(e,r)}),!t())return;n+=1;continue}return t()?r:void 0}}',
    'rg',
  ].join('\n'), { ie: class extends Error {}, setTimeout(fn, ms) { delays.push(ms); if (switchDuringDelay) selected = false; fn(); } });
  const transient = Object.assign(new Error('unavailable'), { name: 'HttpRequestError', status: 503 });
  const current = () => selected;
  const fail = async () => { throw transient; };
  await assert.rejects(retry(fail, current, false), transient);
  assert.deepEqual(delays, [], 'no standalone HTTP retries');
  assert.equal(await retry(() => delays.length ? 'ready' : fail(), current, true), 'ready');
  assert.deepEqual(delays.splice(0), [500]);
  await assert.rejects(retry(fail, current, true), transient);
  assert.deepEqual(delays.splice(0), [500, 1500, 3000]);
  switchDuringDelay = true;
  assert.equal(await retry(fail, current, true), undefined);
  assert.deepEqual(delays, [500]);
});

test('embedded notification refresh waits for the snapshot of each selection', async () => {
  const location = { pathname: '/api/pi-web/browserfixture/g/17/a/fixture/' };
  const reads = [];
  const controller = clientFragment(`new class {
    notifications = this;
    selectedGeneration = 0;
    online = true;
    machineIsReachable(){return this.online}
    ensureSelectedProjection(){}
    async runSelectedRefresh(operation,target){reads.push(target.sessionId)}
    async refreshSessionNotifications(e,t){try{await this.notifications?.refreshSelectedSession(e,t)}catch(e){throw e}}
    refreshSelectedSession(e,t){let n=this.selectedTarget;if(this.disposed||n?.machineId!==t||n.sessionId!==e.id||n.cwd!==e.cwd||!this.machineIsReachable(t))return Promise.resolve();let r=this.selectedGeneration,i=this.selectedRefresh;
      return this.runSelectedRefresh(i,n)}
  }`, { location, reads });
  const select = id => {
    controller.selectedGeneration++;
    controller.selectedTarget = { machineId: 'local', sessionId: id, cwd: '/home/user/workspace' };
    return { id, cwd: controller.selectedTarget.cwd };
  };
  const first = select('first');
  // Machine reachability can change after selection while the snapshot is still in flight.
  await controller.refreshSelectedSession(first, 'local');
  assert.deepEqual(reads, []);
  await controller.refreshSessionNotifications(first, 'local');
  await controller.refreshSelectedSession(first, 'local');
  assert.deepEqual(reads, ['first', 'first']);
  const second = select('second');
  await controller.refreshSessionNotifications(first, 'local');
  await controller.refreshSelectedSession(second, 'local');
  assert.deepEqual(reads, ['first', 'first']);
  controller.online = false;
  await controller.refreshSessionNotifications(second, 'local');
  assert.deepEqual(reads, ['first', 'first']);
  controller.online = true;
  await controller.refreshSelectedSession(second, 'local');
  location.pathname = '/';
  await controller.refreshSelectedSession(select('standalone'), 'local');
  assert.deepEqual(reads, ['first', 'first', 'second', 'standalone']);
});
