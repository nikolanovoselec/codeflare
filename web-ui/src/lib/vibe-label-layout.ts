type Label = { x: number; y: number; width: number; height: number };
type Bounds = { left: number; right: number; top: number; bottom: number };

/** Place measured subtitles in two staggered rows. Clamp the text, never the
 * leader: it stays on the icon axis even when a caption hits the pane edge. */
export function placeVibeLabels(bounds: Bounds, labels: Label[]) {
  const gap = 6;
  const row = Math.max(...labels.map(label => label.height)) + gap;
  for (const firstRow of [0, 1]) {
    const positions = labels.map(({ x, y, width, height }, index) => {
      const left = Math.max(bounds.left, Math.min(x - width / 2, bounds.right - width));
      const top = bounds.bottom - 10 - height - ((index + firstRow) % 2) * row;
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
