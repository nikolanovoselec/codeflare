import { fireEvent, within } from '@solidjs/testing-library';
import { expect } from 'vitest';

// jsdom textContent includes closed disclosures. Read only the initial scan path,
// keeping boundaries between adjacent labels, numbers and links.
export function readingOrder(view: HTMLElement): string {
  const copy = view.cloneNode(true) as HTMLElement;
  copy.querySelectorAll('[hidden], [aria-hidden="true"], script, style, details:not([open]) > :not(summary)').forEach(node => node.remove());
  const walker = document.createTreeWalker(copy, NodeFilter.SHOW_TEXT);
  const words: string[] = [];
  while (walker.nextNode()) words.push(walker.currentNode.textContent ?? '');
  return words.join(' ').replace(/\s+/g, ' ').trim();
}

export async function expandTechnicalDetails(view: HTMLElement) {
  const controls = within(view);
  const name = /technical details/i;
  const toggle = controls.queryByRole('button', { name }) ?? controls.getByText(name, { selector: 'summary' });
  expect(toggle).toBeVisible();
  expect(toggle.tabIndex).toBeGreaterThanOrEqual(0);
  toggle.focus();
  expect(toggle).toHaveFocus();
  await fireEvent.click(toggle);
  return toggle;
}
