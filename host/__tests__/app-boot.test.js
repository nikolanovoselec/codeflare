import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

// Exercise the pre-bundle script with a deterministic clock; no app imports or network.
function boot(t, accent, reduced = false, branding = {}, standalone = false) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const style = new Map();
  const word = { textContent: '' };
  const element = { dataset: { wordmark: 'RENAME', ...branding }, style: { setProperty: (k, v) => style.set(k, v) } };
  const events = new Map();
  const loader = { firstElementChild: word, append(icon) { this.icon = icon; }, remove() { this.removed = true; },
    animate(_frames, duration) { this.fade = duration; this.animation = {}; return this.animation; } };
  const document = { createElement: () => ({}), documentElement: element, getElementById: () => loader,
    removeEventListener: name => events.delete(name),
    addEventListener: (name, fn) => events.set(name, fn) };
  const localStorage = { getItem() { if (accent instanceof Error) throw accent; return JSON.stringify({ accentColor: accent }); } };
  runInNewContext(readFileSync(new URL('../../web-ui/boot.js', import.meta.url), 'utf8'), {
    document, navigator: { standalone }, localStorage, Math: { floor: Math.floor, random: () => 0.99 }, matchMedia: query => ({ matches: query.includes('reduced-motion') ? reduced : standalone === 'android' }), setTimeout, clearTimeout, setInterval, clearInterval,
  });
  return { word, loader, style, ready: () => events.get('app-ready')() };
}

test('REQ-AUTH-029: fast startup skips shuffle and fade with the saved accent', t => {
  const { word, loader, style, ready } = boot(t, '#ff0000', false, { brandAccent: '#c0ffee' });
  assert.equal(style.get('--boot-accent'), '#c0ffee');
  t.mock.timers.tick(149);
  ready();
  assert.equal(loader.removed, true);
  t.mock.timers.tick(500);
  assert.equal(word.textContent, '');
});

test('REQ-SETUP-034: a shared browser never supplies a previous account accent before authentication', t => {
  const { style } = boot(t, '#ff0000', true, { brandOverrides: 'true' });
  assert.equal(style.has('--boot-accent'), false);
});

test('REQ-AUTH-029: slow startup resolves the shared name and stops shuffling on readiness', t => {
  const { word, loader, ready, style } = boot(t, 'url(https://example.invalid)');
  assert.equal(style.has('--boot-accent'), false);
  t.mock.timers.tick(150);
  assert.equal(word.textContent, 'RENAME');
  t.mock.timers.tick(250);
  assert.equal(word.textContent.length, 6);
  assert.notEqual(word.textContent, 'RENAME');
  t.mock.timers.tick(800);
  assert.equal(word.textContent, 'RENAME');
  t.mock.timers.tick(1000);
  assert.notEqual(word.textContent, 'RENAME');
  ready();
  assert.equal(loader.fade, 120);
  loader.animation.onfinish();
  assert.equal(loader.removed, true);
  t.mock.timers.tick(2000);
  assert.equal(word.textContent, 'RENAME');
});

test('REQ-AUTH-029: blocked storage and reduced motion keep a static readable loader', t => {
  const { word, loader, ready, style } = boot(t, new Error('denied'), true);
  assert.equal(style.has('--boot-accent'), false);
  t.mock.timers.tick(400);
  assert.equal(word.textContent, 'RENAME');
  ready();
  assert.equal(loader.removed, true);
});


test('REQ-SETUP-034: branding wins over personal color and the default wordmark from first paint', t => {
  const { word, style } = boot(t, '#ff0000', true, { brandTitle: 'Studio%20%26%20Co', brandAccent: '#112233' });
  assert.equal(style.get('--boot-accent'), '#112233');
  t.mock.timers.tick(150);
  assert.equal(word.textContent, 'Studio & Co');
});

for (const mode of [true, 'android', false]) {
  test(`REQ-SETUP-033: mobile splash pairs the installed icon and title only in standalone mode: ${mode}`, t => {
    const version = 'b'.repeat(64);
    const { word, loader, ready } = boot(t, null, true, { brandIcon: version, brandTitle: 'My%20Studio' }, mode);
    assert.equal(loader.icon, undefined);
    t.mock.timers.tick(150);
    assert.equal(word.textContent, 'My Studio');
    assert.equal(loader.icon?.src, mode ? `/branding/${version}/192.png` : undefined);
    ready();
    assert.equal(loader.removed, true);
  });
}
