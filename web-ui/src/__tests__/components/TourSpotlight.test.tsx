import { cleanup, fireEvent, render, screen, within } from '@solidjs/testing-library';
import { createSignal } from 'solid-js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import TourSpotlight from '../../components/tours/TourSpotlight';

let tick: FrameRequestCallback;
let target: HTMLButtonElement;
let rect: DOMRect;
const viewport = { width: 1200, height: 800, offsetLeft: 0, offsetTop: 0 };
const card = () => screen.getByRole('dialog', { name: /Open files/ });
const button = (name: string) => within(card()).getByRole('button', { name });
const px = (value: string) => Number.parseFloat(value);

beforeEach(() => {
  vi.stubGlobal('visualViewport', { ...viewport });
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { tick = callback; return 1; });
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(function (this: Element) {
    return this.getAttribute('role') === 'dialog' ? 200 : 0;
  });
  target = document.body.appendChild(document.createElement('button'));
  rect = new DOMRect(30, 50, 80, 40);
  target.getBoundingClientRect = () => rect;
});
afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function show(control: HTMLElement = target) {
  const [index, step] = createSignal(0);
  const actions = { onClose: vi.fn(), onBack: vi.fn(), onNext: vi.fn(), onDisable: vi.fn() };
  const view = render(() => <TourSpotlight target={control} title="Open files" body="Choose a folder."
    tour="Workspace" index={index()} count={2} {...actions} />);
  return { ...view, ...actions, step };
}

it('portals a named, described nonmodal step and delegates each action to the parent', () => {
  const view = show();
  expect(view.container).not.toContainElement(card());
  expect(card()).toHaveAccessibleDescription(/Choose a folder/);
  expect(card()).not.toHaveAttribute('aria-modal', 'true');
  expect(card()).toHaveTextContent(/Workspace.*1 of 2/);
  expect(button('Back')).toBeDisabled();
  fireEvent.click(button('Next'));
  view.step(1);
  expect(card()).toHaveTextContent('2 of 2');
  fireEvent.click(button('Finish'));
  fireEvent.click(button('Back'));
  fireEvent.click(button('Close tour'));
  fireEvent.click(button('Turn off tours'));
  expect(view.onNext).toHaveBeenCalledTimes(2);
  expect(view.onBack).toHaveBeenCalledOnce();
  expect(view.onClose).toHaveBeenCalledOnce();
  expect(view.onDisable).toHaveBeenCalledOnce();
});

it('offers keyboard entry without trapping focus and consumes only dismissal on the target', () => {
  const view = show();
  expect(card()).toHaveFocus();
  target.focus();
  expect(target).toHaveFocus();
  expect(fireEvent.keyDown(target, { key: 'Enter' })).toBe(true);
  expect(view.onNext).not.toHaveBeenCalled();
  expect(fireEvent.keyDown(target, { key: 'Escape' })).toBe(false);
  view.unmount();
  expect(fireEvent.keyDown(target, { key: 'Escape' })).toBe(true);
  expect(view.onClose).toHaveBeenCalledOnce();
  expect(target).toHaveFocus();
});

it('leaves typing and composition alone and restores focus only when leaving the card', () => {
  const editor = document.body.appendChild(document.createElement('textarea'));
  editor.focus();
  const view = show();
  view.step(1);
  expect(editor).toHaveFocus();
  expect(fireEvent.keyDown(editor, { key: 'Escape', isComposing: true })).toBe(true);
  expect(fireEvent.keyDown(editor, { key: 'ArrowRight' })).toBe(true);
  expect(view.onClose).not.toHaveBeenCalled();
  button('Finish').focus();
  view.unmount();
  expect(editor).toHaveFocus();
});

// Sample the rendered shielding rectangles, not the placement algorithm.
function blocked(x: number, y: number) {
  return screen.queryAllByTestId('tour-shield').some(({ style }) =>
    x >= px(style.left) && x < px(style.left) + px(style.width) &&
    y >= px(style.top) && y < px(style.top) + px(style.height));
}

it('tracks movement without widening the hole and closes it on detach', () => {
  show();
  expect(blocked(29, 65)).toBe(true);
  expect(blocked(110, 65)).toBe(true);
  expect(blocked(40, 49)).toBe(true);
  expect(blocked(40, 90)).toBe(true);
  expect(blocked(40, 65)).toBe(false);
  rect = new DOMRect(1080, 700, 80, 40);
  tick(16);
  expect(blocked(40, 65)).toBe(true);
  expect(blocked(1100, 730)).toBe(false);
  expect(px(card().style.left) + px(card().style.width)).toBeLessThanOrEqual(1080);
  target.remove();
  tick(32);
  expect(blocked(1100, 730)).toBe(true);
});

it('projects a shadow control through nested frames, clips to frame bounds and handles local Escape', () => {
  const outer = document.body.appendChild(document.createElement('iframe'));
  outer.getBoundingClientRect = () => new DOMRect(100, 200, 500, 400);
  const doc = outer.contentDocument!;
  const inner = doc.body.appendChild(doc.createElement('iframe'));
  inner.getBoundingClientRect = () => new DOMRect(20, 30, 100, 150);
  inner.contentDocument!.body.attachShadow({ mode: 'open' }).append(target);
  const view = show();
  expect(blocked(150, 280)).toBe(false);
  expect(blocked(220, 280)).toBe(true);
  expect(blocked(149, 280)).toBe(true);
  fireEvent.keyDown(target, { key: 'Escape', composed: true });
  expect(view.onClose).toHaveBeenCalledOnce();
});

it('reveals an offscreen control without repeatedly pulling the user back', () => {
  rect = new DOMRect(20, 900, 60, 40);
  target.scrollIntoView = vi.fn(() => { rect = new DOMRect(20, 720, 60, 40); });
  show();
  tick(16);
  expect(blocked(25, 735)).toBe(false);
  rect = new DOMRect(20, 900, 60, 40);
  tick(32);
  expect(blocked(25, 735)).toBe(true);
});

it('uses opposite portrait edges, respects the keyboard viewport and switches to a landscape side', () => {
  Object.assign(window.visualViewport!, { width: 390, height: 650 });
  show();
  expect(px(card().style.top)).toBeGreaterThan(350);
  Object.assign(window.visualViewport!, { height: 370, offsetTop: 100 });
  rect = new DOMRect(90, 370, 80, 40);
  tick(16);
  expect(px(card().style.top)).toBeGreaterThanOrEqual(100);
  expect(px(card().style.top) + 204).toBeLessThan(370);
  Object.assign(window.visualViewport!, { width: 780, height: 360, offsetTop: 0 });
  tick(32);
  rect = new DOMRect(500, 20, 200, 300);
  tick(48);
  expect(px(card().style.left) + px(card().style.width)).toBeLessThan(500);
});

it('keeps oversized targets usable by moving the scrollable card to the other edge', () => {
  Object.assign(window.visualViewport!, { width: 360, height: 420 });
  rect = new DOMRect(0, 0, 360, 420);
  show();
  const before = px(card().style.top);
  fireEvent.click(button('Move tour'));
  tick(16);
  expect(Math.abs(px(card().style.top) - before)).toBeGreaterThan(100);
  expect(px(card().style.maxHeight)).toBeLessThanOrEqual(210);
});
