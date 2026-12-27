type Bounds = Pick<DOMRect, 'left' | 'top' | 'right' | 'bottom'>;

function parentOf(node: Element): Element | null {
  if (node.assignedSlot || node.parentElement) return node.assignedSlot || node.parentElement;
  const root = node.getRootNode();
  return 'host' in root ? (root as ShadowRoot).host : null;
}

// Shadow descendants already report document coordinates. Cross each document
// boundary exactly once, clipping at the frame's inner edge before projecting.
export function project(target: HTMLElement, view: Bounds) {
  let { left, top, right, bottom } = target.getBoundingClientRect();
  let node: Element = target;
  if (!target.isConnected) return;
  let clipped = false;
  while (true) {
    const doc = node.ownerDocument;
    // A control can scroll behind a pane header without leaving the viewport.
    for (let pane = parentOf(node); pane && pane !== doc.documentElement; pane = parentOf(pane)) {
      if (pane.scrollWidth <= pane.clientWidth && pane.scrollHeight <= pane.clientHeight) continue;
      const style = doc.defaultView?.getComputedStyle(pane);
      if (!style) continue;
      const rect = pane.getBoundingClientRect();
      const x = rect.left + pane.clientLeft;
      const y = rect.top + pane.clientTop;
      if (style.overflowX && style.overflowX !== 'visible') {
        clipped ||= left < x || right > x + pane.clientWidth;
        left = Math.max(left, x);
        right = Math.min(right, x + pane.clientWidth);
      }
      if (style.overflowY && style.overflowY !== 'visible') {
        clipped ||= top < y || bottom > y + pane.clientHeight;
        top = Math.max(top, y);
        bottom = Math.min(bottom, y + pane.clientHeight);
      }
    }
    if (doc === document) break;
    const frame = doc.defaultView?.frameElement as HTMLIFrameElement | null;
    if (!frame?.isConnected || frame.contentDocument !== doc) return;
    const box = frame.getBoundingClientRect();
    const width = frame.clientWidth || box.width;
    const height = frame.clientHeight || box.height;
    const sx = box.width / (frame.offsetWidth || box.width || 1);
    const sy = box.height / (frame.offsetHeight || box.height || 1);
    clipped ||= left < 0 || top < 0 || right > width || bottom > height;
    left = box.left + (frame.clientLeft + Math.max(0, left)) * sx;
    right = box.left + (frame.clientLeft + Math.min(width, right)) * sx;
    top = box.top + (frame.clientTop + Math.max(0, top)) * sy;
    bottom = box.top + (frame.clientTop + Math.min(height, bottom)) * sy;
    node = frame;
  }
  clipped ||= left < view.left || right > view.right || top < view.top || bottom > view.bottom;
  left = Math.max(left, view.left);
  top = Math.max(top, view.top);
  right = Math.min(right, view.right);
  bottom = Math.min(bottom, view.bottom);
  if (right > left && bottom > top) return { left, top, right, bottom, clipped };
}
