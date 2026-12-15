import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

// Exercise the pre-bundle script with a deterministic clock; no app imports or network.
function boot(t, accent, reduced = false) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const style = new Map();
  const word = { textContent: '' };
  const element = { dataset: { wordmark: 'RENAME' }, style: { setProperty: (k, v) => style.set(k, v) } };
  const events = new Map();
  const loader = { firstElementChild: word, remove() { this.removed = true; },
    animate(_frames, duration) { this.fade = duration; this.animation = {}; return this.animation; } };
  const document = { documentElement: element, getElementById: () => loader,
    removeEventListener: name => events.delete(name),
    addEventListener: (name, fn) => events.set(name, fn) };
  const localStorage = { getItem() { if (accent instanceof Error) throw accent; return JSON.stringify({ accentColor: accent }); } };
  runInNewContext(readFileSync(new URL('../../web-ui/boot.js', import.meta.url), 'utf8'), {
    document, localStorage, Math: { floor: Math.floor, random: () => 0.99 }, matchMedia: () => ({ matches: reduced }), setTimeout, clearTimeout, setInterval, clearInterval,
  });
  return { word, loader, style, ready: () => events.get('app-ready')() };
}

test('REQ-AUTH-029: fast startup skips shuffle and fade with the saved accent', t => {
  const { word, loader, style, ready } = boot(t, '#c0ffee');
  assert.equal(style.get('--boot-accent'), '#c0ffee');
  t.mock.timers.tick(149);
  ready();
  assert.equal(loader.removed, true);
  t.mock.timers.tick(500);
  assert.equal(word.textContent, '');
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
