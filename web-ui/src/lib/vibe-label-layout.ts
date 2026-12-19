export const vibeCaptions = ['Tasks &\nGraphs', 'Validator', 'Loop', 'Goal'];

type Label = { x: number; y: number; width: number; height: number };
type Bounds = { left: number; right: number; top: number; bottom: number };

/** Place measured subtitles in two staggered rows. Clamp the text, never the
 * leader: it stays on the icon axis even when a caption hits the pane edge. */
export function placeVibeLabels(bounds: Bounds, labels: Label[]) {
  const gap = 6;
  for (const firstRow of [0, 1]) {
    const upper = (i: number) => (i + firstRow) % 2;
    const row = Math.max(...labels.map((label, i) => upper(i) ? 0 : label.height)) + gap;
    const cursor = [bounds.left, bounds.left];
    const positions = labels.map(({ x, y, width, height }, index) => {
      // A wide lower caption must leave the neighbouring leaders clear.
      const lane = upper(index);
      const leftEdge = !lane && index ? Math.max(cursor[lane], labels[index - 1].x + 2) : cursor[lane];
      const rightEdge = !lane && labels[index + 1] ? Math.min(bounds.right, labels[index + 1].x - 2) : bounds.right;
      const left = Math.max(leftEdge, Math.min(x - width / 2, rightEdge - width));
      cursor[lane] = left + width + gap;
      const top = bounds.bottom - 10 - height - lane * row;
      return { left, top, lineX: x - left, lineHeight: y - top - height };
    });
    const fits = positions.every(({ left, top, lineX, lineHeight }, index) => {
      const { width, height, x } = labels[index];
      if (top < bounds.top || left + width > bounds.right || lineHeight <= 0 ||
          height <= 0 || lineX <= 0 || lineX >= width) return false;
      return positions.every((other, j) => {
        if (index === j || other.top + labels[j].height <= top) return true;
        if (other.top >= top + height) return x < other.left || x > other.left + labels[j].width;
        return left + width + gap <= other.left || other.left + labels[j].width + gap <= left;
      });
    });
    if (fits) return positions;
  }
  return [];
}
