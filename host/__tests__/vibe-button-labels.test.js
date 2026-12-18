import assert from 'node:assert/strict';
import test from 'node:test';
import { placeVibeLabels } from '../../web-ui/src/lib/vibe-label-layout.ts';

// 11px type × 1.5 line height + 2px top and bottom padding, rounded by offsetHeight.
const controls = [43, 76, 43, 43].map((width, index) => ({ width, height: 21, x: 82 + index * 44, y: 380 }));

test('REQ-AGENT-320: stagger workflow captions above Chat without crossing labels or leaders', () => {
  for (const [left, width, bottom] of [[0, 320, 192], [0, 390, 114], [321, 798, 305]]) {
    const bounds = { left, right: left + width, top: 52, bottom };
    const buttons = controls.map(control => ({ ...control, x: left + control.x + width - 307 }));
    const labels = placeVibeLabels(bounds, buttons);
    assert.equal(labels.length, 4);
    assert.ok(new Set(labels.map(label => label.top)).size > 1);
    for (const [index, { left: x, top, lineX, lineHeight }] of labels.entries()) {
      const { width: w, height, x: center, y } = buttons[index];
      assert.ok(x >= left && x + w <= bounds.right && top >= bounds.top && top + height < bottom);
      assert.ok(lineX > 0 && lineX < w);
      assert.equal(x + lineX, center);
      assert.equal(top + height + lineHeight, y);
      for (const [other, label] of labels.entries()) {
        if (other === index) continue;
        const neighbour = buttons[other];
        assert.ok(label.left + neighbour.width < x || label.left > x + w || label.top + neighbour.height < top || label.top > top + height);
        if (label.top > top) assert.ok(center < label.left || center > label.left + neighbour.width);
      }
    }
  }
});

test('REQ-AGENT-320: keep captions inside pane edges and omit them rather than cover controls in a short viewport', () => {
  const bounds = { left: 75, right: 224, top: 0, bottom: 150 };
  const labels = placeVibeLabels(bounds, controls);
  assert.equal(labels.length, 4);
  assert.ok(labels[0].left >= bounds.left && labels[3].left + controls[3].width <= bounds.right);
  assert.equal(labels[0].left + labels[0].lineX, 82);
  assert.equal(labels[3].left + labels[3].lineX, 214);
  assert.deepEqual(placeVibeLabels({ ...bounds, bottom: 24 }, controls), []);
  assert.deepEqual(placeVibeLabels({ ...bounds, left: 90 }, controls), []);
  assert.deepEqual(placeVibeLabels(bounds, controls.map(control => ({ ...control, width: 120 }))), []);
});
