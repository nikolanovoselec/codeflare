import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const modules = existsSync(join(repo, 'preseed/agents/pi/node_modules'))
  ? join(repo, 'preseed/agents/pi/node_modules') : '/opt/codeflare/pi-agent/npm/node_modules';
const themeDir = join(modules, '@earendil-works/pi-coding-agent/dist/modes/interactive/theme');
const assembly = readFileSync(join(repo, 'entrypoint.sh'), 'utf8').split(`node - "$pi_settings" <<'NODE'\n`)[1].split('\nNODE')[0];

test('REQ-TERM-054: Classic defaults to Codeflare without resetting a saved Pi selection', t => {
  const dir = mkdtempSync(join(tmpdir(), 'classic-settings-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'settings.json');
  function boot(mode = 'classic') {
    const result = spawnSync(process.execPath, ['-', path], { input: assembly, encoding: 'utf8',
      env: { ...process.env, CODEFLARE_TERMINAL_MODE: mode } });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(readFileSync(path, 'utf8'));
  }
  assert.equal(boot('herdr').theme, undefined);
  rmSync(path);
  assert.equal(boot().theme, 'Codeflare');
  writeFileSync(path, JSON.stringify({ themes: ['personal.json'] }));
  const defaults = boot();
  assert.equal(defaults.theme, 'Codeflare');
  assert.ok(defaults.themes.includes('personal.json'));
  for (const theme of ['system', 'dark', 'light/dark', 'personal']) {
    writeFileSync(path, JSON.stringify({ ...defaults, theme }));
    const saved = boot();
    assert.equal(saved.theme, theme);
    assert.deepEqual(saved.themes, defaults.themes);
  }
});

// Exercise the real startup adapter and browser handler. Stand in only for
// Open TUI's header registration and xterm's OSC transport in the Node lane.
async function mountClassic(t, dir, pane, theme) {
  const { attachClassicTheme } = await import('../../web-ui/src/lib/terminal-theme.ts');
  const handlers = new Map();
  attachClassicTheme({ registerOscHandler(id, handle) { handlers.set(id, handle); } }, pane);
  const env = { TERMINAL_ID: '1', MANUAL_TAB: '', HERDR_ENV: '', PI_CODING_AGENT_DIR: dir };
  for (const [key, value] of Object.entries(env)) {
    const prior = process.env[key];
    t.after(() => { if (prior === undefined) delete process.env[key]; else process.env[key] = prior; });
    process.env[key] = value;
  }
  writeFileSync(join(dir, 'open-tui.json'), '{}');
  const stub = `export default pi => {
    pi.on('session_start', (_, ctx) => ctx.ui.setHeader(() => ({
      render: width => ctx.model ? [ctx.ui.theme.fg('accent', [width, ctx.model.provider, ctx.model.id, pi.getThinkingLevel(), ctx.cwd, ctx.preview].join(' '))] : [],
      invalidate() {},
    })));
    pi.on('turn_end', event => event.proposal);
  }`;
  const hooks = registerHooks({ resolve(specifier, context, next) {
    if (context.parentURL?.endsWith('/startup-header.ts')) {
      if (specifier.includes('pi-open-tui/')) return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(stub) };
      if (specifier.startsWith('@earendil-works/')) return next(join(modules, specifier, 'dist/index.js'), context);
    }
    return next(specifier, context);
  } });
  const { default: start } = await import('../../preseed/agents/pi/extensions/startup-header.ts').finally(() => hooks.deregister());
  const events = new Map();
  let header, observer;
  let thinking = 'low';
  start({ on(name, handle) { events.set(name, handle); }, getThinkingLevel: () => thinking });
  const write = process.stdout.write.bind(process.stdout);
  t.mock.method(process.stdout, 'write', (chunk, ...args) => {
    const signal = typeof chunk === 'string' && /^\x1b\](\d+);([01])\x07$/.exec(chunk);
    if (signal) return handlers.get(Number(signal[1]))(signal[2]);
    return write(chunk, ...args);
  });
  const context = { mode: 'tui', hasUI: true, cwd: '/repo', preview: 'A' };
  async function mount() {
    header = observer = undefined;
    await events.get('session_start')({}, Object.assign(context, { ui: {
      theme, notify() {}, setHeader(factory) { header = factory(); },
      setWidget(_, factory) { observer = factory?.({}, theme); },
    } }));
    return header;
  }
  assert.ok(await mount());
  const turnEnd = (event, mode = 'tui') => events.get('turn_end')(event, { mode, hasUI: true, ui: { theme } });
  return { mount, turnEnd, context, effort(value) { thinking = value; }, redraw() {
    header?.render(80);
    if (observer) assert.deepEqual(observer.render(80), []);
  } };
}

test('REQ-AGENT-161: a stable header reuses the frame until invalidated and tracks all visible inputs', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'classic-frame-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let color = 'blue';
  const theme = { name: 'dark', fg: (_, value) => `${color}:${value}` };
  const { context, mount, effort } = await mountClassic(t, dir, { toggleAttribute() {} }, theme);
  context.model = { id: 'm', provider: 'p' };
  const header = await mount();
  const first = header.render(80);
  assert.deepEqual(first, ['blue:80 p m low /repo A']);
  first[0] = 'caller changed the array';
  context.preview = 'B'; // new native content is published on component invalidation
  assert.deepEqual(header.render(80), ['blue:80 p m low /repo A']);
  header.invalidate();
  assert.deepEqual(header.render(80), ['blue:80 p m low /repo B']);
  color = 'red';
  assert.deepEqual(header.render(80), ['red:80 p m low /repo B']);
  context.model.id = 'other';
  assert.match(header.render(80)[0], /p other/);
  context.model.provider = 'new';
  assert.match(header.render(80)[0], /new other/);
  effort('high');
  assert.match(header.render(80)[0], /high/);
  context.cwd = '/next';
  assert.match(header.render(80)[0], /next/);
  assert.match(header.render(72)[0], /^red:72/);
  assert.deepEqual(header.render(0), []);
});

test('REQ-AGENT-367 AC5: queued input reaches the terminal before tool-turn dispatch continues', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'classic-input-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { turnEnd } = await mountClassic(t, dir, { toggleAttribute() {} }, { name: 'dark' });
  const { Editor, TuiMainScreen, stripTerminalSequences } = await import(join(modules, '@earendil-works/pi-tui/dist/index.js'));
  let input, screen = '';
  const tui = new TuiMainScreen({
    columns: 80, rows: 24, start(receive) { input = receive; }, stop() {}, hideCursor() {}, showCursor() {},
    write(text) { screen += stripTerminalSequences(text); },
  });
  const editor = new Editor(tui, { borderColor: text => text, selectList: {} });
  tui.addChild(editor);
  tui.setFocus(editor);
  tui.start();
  t.after(() => tui.stop());
  const proposal = { entries: [{ type: 'custom', customType: 'fixture', data: 1 }], continue: true };
  const event = { type: 'turn_end', outcome: 'completed', toolResults: [{ role: 'toolResult' }], proposal };
  const queued = setImmediate(() => input('q'));
  t.after(() => clearImmediate(queued));
  assert.deepEqual(await turnEnd(event), proposal);
  assert.equal(editor.getText(), 'q');
  assert.ok(screen.includes('q'), 'the editor must paint the key before the next extension runs');
  assert.equal(await turnEnd(event, 'rpc'), undefined);
});

test('REQ-TERM-054: Pi loads four distinct Classic fills and keeps the remaining system colors', async t => {
  const { classicTheme, terminalColors } = await import('../../image/pi-classic-theme.mjs');
  const { generateSystemThemeColors } = await import(join(themeDir, 'system-theme.js'));
  const { loadThemeFromPath, setThemeJsonValidator, setThemeInstance, theme: activeTheme } = await import(join(themeDir, 'theme.js'));
  const { validateThemeJson } = await import(join(themeDir, 'theme-schema.js'));
  setThemeJsonValidator(validateThemeJson);
  const dir = mkdtempSync(join(tmpdir(), 'classic-theme-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'Codeflare.json');
  const config = await classicTheme(modules);
  writeFileSync(file, JSON.stringify(config));
  const theme = loadThemeFromPath(file, 'truecolor');
  assert.equal(theme.name, 'Codeflare');
  const roles = ['userMessageBg', 'toolPendingBg', 'toolSuccessBg', 'toolErrorBg'];
  assert.equal(new Set(roles.map(role => theme.getBgAnsi(role))).size, 4);
  for (const role of roles) assert.match(theme.getBgAnsi(role), /^\x1b\[48;2;/);
  for (const [role, color] of Object.entries(generateSystemThemeColors(terminalColors).colors)) {
    if (!roles.includes(role)) assert.equal(config.colors[role], color, role);
  }

  const { UserMessageComponent } = await import(join(themeDir, '../components/user-message.js'));
  setThemeInstance(theme);
  const submitted = new UserMessageComponent('Submitted prompt').render(60).find(line => line.includes('Submitted prompt'));
  assert.ok(submitted.includes(theme.getBgAnsi('userMessageBg')));
  const { parseHTML } = await import(join(modules, 'linkedom/esm/index.js'));
  const { colors } = generateSystemThemeColors(terminalColors);
  const css = readFileSync(join(repo, 'web-ui/src/styles/terminal.css'), 'utf8');
  const { document } = parseHTML(`<html><head><style>${css}</style></head><body>
    <div class="terminal-container--pi"><div class="xterm-rows"><span>row</span></div></div></body></html>`);
  const pane = document.querySelector('div');
  const cell = document.querySelector('span');
  const { mount, redraw } = await mountClassic(t, dir, pane, activeTheme);
  const { applyAccentColor } = await import('../../web-ui/src/lib/settings.ts');
  globalThis.document = document;
  t.after(() => { delete globalThis.document; });
  const root = document.documentElement.style;
  const tokens = readFileSync(join(repo, 'web-ui/src/styles/design-tokens.css'), 'utf8');
  const tokenStyle = document.createElement('style');
  tokenStyle.textContent = tokens;
  document.head.append(tokenStyle);
  const accent = tokenStyle.sheet.cssRules.find(rule => rule.selectorText === ':root').style.getPropertyValue('--accent-hsl');
  const rules = [...document.querySelector('style').sheet.cssRules].filter(rule => rule.selectorText);
  // Match Pi's output in an xterm cell. Chromium covers the full browser cascade.
  function fill(role) {
    const channels = theme.getBgAnsi(role).slice(7, -1).split(';').map(Number);
    const hex = '#' + channels.map(n => n.toString(16).padStart(2, '0')).join('');
    cell.setAttribute('style', `background-color:${hex};`);
    const active = rules.filter(rule => cell.matches(rule.selectorText));
    for (const { style } of active) {
      assert.equal(style.getPropertyValue('opacity'), '');
      assert.equal(style.getPropertyValue('color'), '');
    }
    const override = active.findLast(rule => rule.style.getPropertyPriority('background-color') === 'important');
    return override?.style.getPropertyValue('background-color').replace('var(--accent-hsl)', accent.replace(/var\((--[a-z-]+)\)/g, (_, key) => root.getPropertyValue(key))) ?? hex;
  }
  for (const [color, hue] of [['#ff8000', 30], ['#00d5ff', 190]]) {
    applyAccentColor(color);
    assert.equal(fill('userMessageBg'), `hsla(${hue}, 100%, 50%, 0.7)`);
    for (const role of roles.slice(1)) assert.equal(fill(role), colors[role] + Math.round(255 * 0.7).toString(16));
    assert.equal(fill('selectedBg'), colors.selectedBg);
  }
  const personal = join(dir, 'personal.json');
  writeFileSync(personal, JSON.stringify({ ...config, name: 'personal' }));
  setThemeInstance(loadThemeFromPath(personal, 'truecolor'));
  redraw();
  const custom = new UserMessageComponent('Custom prompt').render(60).find(line => line.includes('Custom prompt'));
  assert.ok(custom.includes(theme.getBgAnsi('userMessageBg')));
  for (const role of roles) assert.equal(fill(role), config.colors[role]);
  const rejected = join(dir, 'open-tui.json');
  writeFileSync(rejected, '{broken');
  assert.equal(await mount(), undefined, 'keep the built-in header');
  setThemeInstance(theme);
  redraw();
  assert.equal(fill('userMessageBg'), 'hsla(190, 100%, 50%, 0.7)');
  setThemeInstance(loadThemeFromPath(personal, 'truecolor'));
  redraw();
  for (const role of roles) assert.equal(fill(role), config.colors[role]);
  assert.equal(readFileSync(rejected, 'utf8'), '{broken');
  pane.className = 'pi-web-chat';
  setThemeInstance(theme);
  redraw();
  for (const role of roles) assert.equal(fill(role), config.colors[role]);
});
