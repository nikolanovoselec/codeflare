import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { fixtureEsbuild } from '../__fixtures__/pi-esbuild.mjs';

// Exercise the real viewport adapter without mounting Solid or a network session.
const source = readFileSync(new URL('../../web-ui/src/components/PiWebChat.tsx', import.meta.url), 'utf8');
const { code } = fixtureEsbuild().esbuild.transformSync(source, { loader: 'tsx', format: 'cjs' });

const local = new URL('../../preseed/agents/pi/node_modules/linkedom/esm/index.js', import.meta.url);
const { parseHTML } = await import(existsSync(local) ? local.href : '/opt/codeflare/pi-agent/npm/node_modules/linkedom/esm/index.js');

// Linkedom supplies retained DOM; model its missing layout engine. The Solid
// component and packaged Chromium cases cover actual layout and frame lifetime.
for (const tablet of [false, true]) test(`REQ-AGENT-287 AC6: keep the typing edge visible across keyboard resize and a delayed return, tablet=${tablet}`, () => {
  const viewport = Object.assign(new EventTarget(), { height: 900, scale: 1, offsetTop: 0 });
  const win = Object.assign(new EventTarget(), { visualViewport: viewport, innerHeight: 900, matchMedia: () => ({ matches: tablet }) });
  const doc = Object.assign(new EventTarget(), { visibilityState: 'visible', documentElement: { clientHeight: 900 } });
  const frames = new Set(), deadlines = new Set();
  const module = { exports: {} };
  const keyboard = Object.assign(new EventTarget(), { overlaysContent: true, boundingRect: { height: 0, top: 0 } });
  const mobile = { getVirtualKeyboard: () => keyboard, disableVirtualKeyboardOverlay() { keyboard.overlaysContent = false; } };
  runInNewContext(code, { module, require: name => name === '../lib/mobile' ? mobile : {}, window: win, document: doc,
    setTimeout(fn) { deadlines.add(fn); return fn; }, clearTimeout(fn) { deadlines.delete(fn); },
    requestAnimationFrame(fn) { frames.add(fn); return fn; }, cancelAnimationFrame(fn) { frames.delete(fn); } });
  const { document } = parseHTML('<html><body><main class="layout-workspace"><section><iframe></iframe></section></main></body></html>');
  const workspace = document.querySelector('main'), region = document.querySelector('section'), frame = region.querySelector('iframe');
  const content = parseHTML('<html><body><textarea></textarea></body></html>').document;
  Object.defineProperty(frame, 'contentDocument', { value: content });
  const composer = content.querySelector('textarea');
  composer.value = 'unsent';
  let bottom = 900, inset;
  workspace.getBoundingClientRect = () => ({ bottom });
  frame.getBoundingClientRect = () => ({ top: 60, bottom: bottom - parseFloat(region.style.marginBlockEnd)
    - parseFloat(workspace.style.getPropertyValue('--workspace-keyboard-inset')) });
  composer.getBoundingClientRect = () => ({ bottom: frame.getBoundingClientRect().bottom - 60 - 24 });
  const binding = module.exports.watchChatViewport(region, (inner, outer) => {
    region.style.marginBlockEnd = inner + 'px';
    workspace.style.setProperty('--workspace-keyboard-inset', outer + 'px');
    inset = inner + outer;
  });
  const visible = () => {
    assert.equal(region.querySelector('iframe'), frame);
    assert.equal(frame.contentDocument.querySelector('textarea'), composer);
    assert.equal(composer.value, 'unsent');
    assert.equal(keyboard.overlaysContent, false);
    assert.equal(tablet ? region.style.marginBlockEnd : workspace.style.getPropertyValue('--workspace-keyboard-inset'), '0px');
    const edge = Math.min(viewport.offsetTop + viewport.height, keyboard.boundingRect.height ? keyboard.boundingRect.top : Infinity);
    assert.equal(frame.getBoundingClientRect().bottom, Math.min(bottom, edge));
    assert.ok(frame.getBoundingClientRect().top + composer.getBoundingClientRect().bottom <= edge);
  };
  binding.select(true);
  visible();
  assert.equal(inset, 0);
  win.innerHeight = viewport.height = 600;
  viewport.dispatchEvent(new Event('resize'));
  assert.equal(inset, 300);
  visible();
  viewport.scale = 1.0000001;
  viewport.height = 525;
  viewport.offsetTop = 35;
  viewport.dispatchEvent(new Event('scroll'));
  assert.equal(inset, 340);
  visible();
  viewport.height = 0;
  viewport.dispatchEvent(new Event('resize'));
  assert.equal(inset, 340, 'ignore transient zero-sized viewport');
  viewport.height = 525;
  bottom = 560;
  win.dispatchEvent(new Event('resize'));
  assert.equal(inset, 0, 'the workspace already fits');
  binding.select(false);
  keyboard.overlaysContent = true;
  bottom = 900;
  binding.select(true);
  visible();
  assert.equal(inset, 340, 'reselect Chat with the keyboard already open');
  viewport.height = 865;
  doc.dispatchEvent(new Event('visibilitychange'));
  assert.equal(inset, 0);
  viewport.height = 565;
  for (const frame of [...frames]) if (frames.delete(frame)) frame();
  assert.equal(inset, 300, 'foreground without a second viewport event');
  visible();
  // A Send tap can blur inside the frame before the OS has finished
  // retracting the keyboard. Neither the workspace nor the iframe resizes.
  binding.settle();
  for (const frame of [...frames]) if (frames.delete(frame)) frame();
  assert.equal(inset, 300, 'do not uncover a still-open keyboard');
  viewport.height = 865;
  for (const callback of [...deadlines]) if (deadlines.delete(callback)) callback();
  assert.equal(inset, 0, 'release the old keyboard space without another resize');
  visible();
  viewport.height = 565;
  viewport.dispatchEvent(new Event('resize'));
  binding.settle();
  viewport.height = 865;
  for (const frame of [...frames]) if (frames.delete(frame)) frame();
  assert.equal(inset, 0, 'refit on the next paint when geometry is ready');
  viewport.height = 565;
  viewport.dispatchEvent(new Event('resize'));
  for (const callback of [...deadlines]) if (deadlines.delete(callback)) callback();
  assert.equal(inset, 300, 'keep a reopened keyboard clear');
  binding.settle();
  viewport.scale = 1.25;
  viewport.dispatchEvent(new Event('resize'));
  assert.equal(inset, 0, 'zoom is not a keyboard');
  viewport.scale = 1;
  viewport.height = 900;
  viewport.offsetTop = 0;
  keyboard.boundingRect = { top: 510, height: 390 };
  keyboard.dispatchEvent(new Event('geometrychange'));
  assert.equal(inset, 390, 'overlay keyboard without visual viewport resize');
  visible();
  viewport.height = 510;
  viewport.dispatchEvent(new Event('resize'));
  assert.equal(inset, 390, 'keyboard and visual viewport never stack');
  bottom = 510;
  win.dispatchEvent(new Event('resize'));
  assert.equal(inset, 0, 'resized workspace already clears the keyboard');
  bottom = viewport.height = 900;
  keyboard.boundingRect = { top: 0, height: 0 };
  keyboard.dispatchEvent(new Event('geometrychange'));
  visible();
  // Android Back can keep the editor focused. The final resize can arrive
  // before the viewport finishes growing, with no subsequent blur or Send.
  binding.settle(true);
  viewport.height = 550;
  viewport.dispatchEvent(new Event('resize'));
  for (const callback of [...deadlines]) if (deadlines.delete(callback)) callback();
  assert.equal(inset, 350, 'a stationary open keyboard stays clear');
  viewport.height = 810;
  viewport.dispatchEvent(new Event('resize'));
  assert.equal(inset, 90, 'follow a keyboard that is still retracting');
  viewport.height = 900;
  for (const callback of [...deadlines]) if (deadlines.delete(callback)) callback();
  assert.equal(inset, 0, 'recenter after Back without blur or a final resize');
  visible();
  viewport.height = 899.625;
  viewport.dispatchEvent(new Event('resize'));
  assert.equal(inset, 0, 'fractional viewport rounding is not an open keyboard');
  viewport.height = 900;
  // Focus can precede the final keyboard geometry, without a resize event.
  binding.settle(true);
  viewport.height = 410;
  viewport.scale = 1.2;
  viewport.offsetTop = 30;
  for (const callback of [...deadlines]) if (deadlines.delete(callback)) callback();
  assert.equal(inset, 460, 'focused prompt above a keyboard with non-unit browser scale');
  visible();
  viewport.height = 750;
  viewport.dispatchEvent(new Event('resize'));
  assert.equal(inset, 0, 'pinch zoom alone still reserves nothing');
  binding.settle(false);
  win.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
  binding.dispose();
  keyboard.boundingRect = { top: 380, height: 520 };
  keyboard.dispatchEvent(new Event('geometrychange'));
  viewport.scale = 1;
  viewport.dispatchEvent(new Event('resize'));
  for (const frame of frames) frame();
  for (const callback of deadlines) callback();
  assert.equal(inset, 0, 'retired listeners and frames no longer resize Chat');
});
