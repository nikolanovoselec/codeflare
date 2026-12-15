/** Keep the tip on one line when it fits; otherwise balance two lines. */
export function fitTip(text: string, widths: number[], available: number) {
  const total = widths.reduce((sum, width) => sum + width, 0);
  if (total <= available) return { breakAt: -1, measure: total, scale: 1 };

  let breakAt = -1;
  let longest = total;
  let left = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === ' ') {
      const right = total - left - widths[i];
      if (Math.max(left, right) < longest) {
        breakAt = i;
        longest = Math.max(left, right);
      }
    }
    left += widths[i];
  }
  // Only condense when even the best word break would need a third line.
  const measure = Math.min(available, longest);
  return { breakAt, measure, scale: longest > 0 ? measure / longest : 1 };
}
