import assert from 'node:assert/strict';
import test from 'node:test';
import { bindWorkflowTooltip } from '../../image/pi-web/codeflare-chrome/browser/index.js';

function setup(t, help, pause) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const lifetime = new AbortController();
  const doc = new EventTarget();
  let tip, clicks = 0;
  doc.defaultView = { innerWidth: 320, innerHeight: 640 };
  doc.body = { append(el) { tip = el; } };
  doc.createElement = () => ({ style: {}, setAttribute() {}, offsetWidth: 160, offsetHeight: 42, remove() { tip = undefined; } });
  const button = Object.assign(new EventTarget(), { isConnected: true, ariaPressed: 'true', ownerDocument: doc, ariaDescription: help,
    getBoundingClientRect: () => ({ left: 280, right: 320, top: 0, bottom: 40, width: 40 }) });
  const cancel = bindWorkflowTooltip(button, lifetime.signal, pause);
  button.addEventListener('click', () => clicks++);
  function send(type, pointerType = 'touch', detail = 1) {
    button.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), { pointerType, pointerId: 1, isPrimary: true, button: 0, detail }));
  }
  t.after(() => lifetime.abort());
  return { send, cancel, button, tip: () => tip, clicks: () => clicks };
}

for (const help of ['Tasks & Graphs', 'Validator', 'Loop', 'Goal', 'Show events', 'Hide events']) {
  test(`REQ-AGENT-320 AC4: ${help} hover and touch preview do not activate`, t => {
    const h = setup(t, help);
    h.send('pointerenter', 'mouse');
    assert.equal(h.tip().textContent, help);
    assert.ok(parseFloat(h.tip().style.left) + 160 <= 320 && parseFloat(h.tip().style.top) >= 40);
    h.send('pointerleave', 'mouse');
    assert.equal(h.tip(), undefined);
    h.send('pointerdown');
    t.mock.timers.tick(700);
    assert.equal(h.tip().textContent, help);
    h.send('pointerup'); h.send('click');
    assert.equal(h.clicks(), 0);
    h.send('pointerdown'); h.send('pointerup'); h.send('click');
    h.send('click', '', 0);
    assert.equal(h.clicks(), 2);
  });
}

test('REQ-AGENT-351: touch preview, cancelled hold and intentional pause are distinct', t => {
  let pauses = 0;
  const h = setup(t, 'Show graph. Keep holding to pause.', () => pauses++);
  h.send('pointerdown'); t.mock.timers.tick(700); h.send('pointerup'); h.send('click');
  assert.equal(pauses, 0);
  h.send('pointerdown'); t.mock.timers.tick(1600);
  assert.match(h.tip().textContent, /release to pause/i);
  h.cancel(); h.send('pointerup'); h.send('click');
  assert.equal(pauses, 0);
  h.send('pointerdown'); t.mock.timers.tick(1600); h.send('pointerup'); h.send('click');
  assert.equal(pauses, 1);
  h.send('pointerdown', 'mouse'); t.mock.timers.tick(550); h.send('pointerup', 'mouse'); h.send('click', 'mouse');
  assert.equal(pauses, 2);
  assert.equal(h.clicks(), 0);
});

for (const [width, height] of [[320, 640], [390, 844], [1280, 900]]) {
  test(`REQ-AGENT-320 AC4: help follows each button at ${width}px`, t => {
    const h = setup(t, 'Tasks & Graphs');
    const win = h.button.ownerDocument.defaultView;
    Object.assign(win, { innerWidth: width, innerHeight: height });
    for (const [index, label] of ['Tasks & Graphs', 'Validator', 'Loop', 'Goal', 'Show events', 'Hide events'].entries()) {
      const x = index < 4 ? width - 260 + index * 44 : width - 22;
      const y = index < 4 ? height - 32 : 22;
      h.button.getBoundingClientRect = () => ({ left: x - 22, top: y - 22, bottom: y + 22, right: x + 22, width: 44 });
      h.button.ariaDescription = label;
      h.send('pointerenter', 'mouse');
      const { left, top } = h.tip().style;
      assert.equal(parseFloat(left), Math.min(width - 164, Math.max(4, x - 80)));
      assert.equal(parseFloat(top), index < 4 ? y - 72 : y + 30);
      assert.equal(h.tip().textContent, label);
      h.send('pointerleave', 'mouse');
      h.send('pointerdown'); t.mock.timers.tick(700);
      assert.deepEqual(h.tip().style, { left, top });
      assert.equal(h.tip().textContent, label);
      h.send('pointerup'); h.send('click');
    }
    assert.equal(h.clicks(), 0);
  });
}
