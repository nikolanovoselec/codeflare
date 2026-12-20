import assert from 'node:assert/strict';
import test from 'node:test';
import { placeVibeLabels, vibeCaptions } from '../../web-ui/src/lib/vibe-label-layout.ts';

// 11px type × 1.5 line height + 2px top and bottom padding, rounded by offsetHeight.
const controls = [43, 76, 43, 43].map((width, index) => ({ width, height: 21, x: 82 + index * 44, y: 380 }));

test('REQ-AGENT-346: stagger workflow captions above Chat without crossing labels or leaders', () => {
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

test('REQ-AGENT-346: keep captions inside pane edges and omit them rather than cover controls in a short viewport', () => {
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

test('REQ-AGENT-346: two-line Tasks & Graphs fits above or below single-line neighbours', () => {
  assert.deepEqual(vibeCaptions[0].split('\n'), ['Tasks &', 'Graphs']);
  for (const width of [320, 390, 1280]) for (const step of [36, 44]) {
    const labels = [64, 76, 43, 43].map((w, i) => ({ width: w, height: Math.round(vibeCaptions[i].split('\n').length * 16.5 + 4),
      x: width - 260 + step * i, y: 200 }));
    const placed = placeVibeLabels({ left: 6, right: width - 6, top: 46, bottom: 121 }, labels);
    assert.equal(placed.length, 4);
    for (const [i, a] of placed.entries()) {
      assert.equal(a.left + a.lineX, labels[i].x);
      assert.ok(a.top >= 46 && a.top + labels[i].height < 121);
      for (const [j, b] of placed.entries()) if (i !== j) {
        assert.ok(a.left + labels[i].width < b.left || b.left + labels[j].width < a.left ||
          a.top + labels[i].height < b.top || b.top + labels[j].height < a.top);
        if (b.top > a.top + labels[i].height) assert.ok(labels[i].x < b.left || labels[i].x > b.left + labels[j].width);
      }
    }
  }
});

test('REQ-AGENT-346: wide branded labels stay clear at 120% on a narrow phone', () => {
  const labels = [90, 111, 60, 60].map((width, i) => ({ width, height: i ? 30 : 55, x: 65 + i * 36, y: 200 }));
  const positions = placeVibeLabels({ left: 6, right: 314, top: 20, bottom: 140 }, labels);
  assert.equal(positions.length, 4);
  for (const [i, a] of positions.entries()) for (const [j, b] of positions.entries()) {
    if (i === j) continue;
    assert.equal(a.left + a.lineX, labels[i].x);
    if (b.top > a.top + labels[i].height) assert.ok(labels[i].x < b.left || labels[i].x > b.left + labels[j].width);
    else if (a.top < b.top + labels[j].height) assert.ok(a.left + labels[i].width < b.left || b.left + labels[j].width < a.left);
  }
});
