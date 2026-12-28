import { cleanup, fireEvent, render, screen, within } from '@solidjs/testing-library';
import { createSignal, flush } from 'solid-js';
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

function show(control: HTMLElement = target, inset = false) {
  const [index, step] = createSignal(0);
  const actions = { onClose: vi.fn(), onBack: vi.fn(), onNext: vi.fn(), onDisable: vi.fn() };
  const view = render(() => <TourSpotlight target={control} inset={inset} title="Open files" body="Choose a folder."
    tour="Workspace" index={index()} count={2} {...actions} />);
  return { ...view, ...actions, step };
}

it('portals a named, described nonmodal step and delegates each action to the parent', () => {
  const view = show();
  expect(view.container).not.toContainElement(card());
  expect(card()).toHaveAccessibleDescription(/Choose a folder/);
  expect(card()).not.toHaveAttribute('aria-modal', 'true');
  expect(within(card()).getByText('Guided tour')).toBeVisible();
  expect(card()).toHaveTextContent(/Workspace.*1 of 2/);
  expect(button('Back')).toBeDisabled();
  fireEvent.click(button('Next'));
  view.step(1);
  flush();
  expect(card()).toHaveTextContent(/Guided tour.*Workspace.*2 of 2/);
  fireEvent.click(button('Finish'));
  fireEvent.click(button('Back'));
  fireEvent.click(button('Close tour'));
  fireEvent.click(button('Turn off tours'));
  expect(view.onNext).toHaveBeenCalledTimes(2);
  expect(view.onBack).toHaveBeenCalledOnce();
  expect(view.onClose).toHaveBeenCalledOnce();
  expect(view.onDisable).toHaveBeenCalledOnce();
});

it('reports compass progress as the step and available total change', () => {
  const [index, setIndex] = createSignal(0);
  const [count, setCount] = createSignal(3);
  render(() => <TourSpotlight target={target} title="Open files" body="Choose a folder."
    tour="Workspace" index={index()} count={count()}
    onBack={() => setIndex(0)} onNext={() => setIndex(1)} onClose={vi.fn()} onDisable={vi.fn()} />);
  const progress = () => within(card()).getByRole('progressbar', { name: 'Workspace' });
  expect(progress()).toHaveAttribute('aria-valuenow', '1');
  expect(progress()).toHaveAttribute('aria-valuemax', '3');
  fireEvent.click(button('Next'));
  expect(progress()).toHaveAttribute('aria-valuetext', 'Step 2 of 3');
  flush(() => setCount(2));
  expect(progress()).toHaveAttribute('aria-valuemax', '2');
  expect(progress()).toHaveAttribute('aria-valuenow', '2');
  expect(progress()).toHaveTextContent('Step 2 of 2');
  expect(button('Finish')).toBeEnabled();
  fireEvent.click(button('Back'));
  expect(progress()).toHaveAttribute('aria-valuetext', 'Step 1 of 2');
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
  expect(document.querySelector('.tour-connector path')).not.toHaveAttribute('d');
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

it('keeps the full highlight inside viewport edges without expanding the clickable area', () => {
  Object.assign(window.visualViewport!, { width: 390, height: 844 });
  rect = new DOMRect(246, 2, 44, 44);
  show();
  const ring = document.querySelector<HTMLElement>('.tour-ring')!;
  expect(px(ring.style.top)).toBeGreaterThan(0);
  expect(px(ring.style.top)).toBeLessThanOrEqual(rect.top);
  expect(px(ring.style.top) + px(ring.style.height)).toBeGreaterThanOrEqual(rect.bottom);
  expect(blocked(245, 24)).toBe(true);
  expect(blocked(247, 24)).toBe(false);
  rect = new DOMRect(346, 800, 44, 44);
  tick(16);
  expect(px(ring.style.left) + px(ring.style.width)).toBeLessThan(390);
  expect(px(ring.style.top) + px(ring.style.height)).toBeLessThan(844);
  expect(blocked(389, 843)).toBe(false);
});

it('attaches the card to the target in portrait, keyboard and landscape viewports', () => {
  Object.assign(window.visualViewport!, { width: 390, height: 650 });
  rect = new DOMRect(246, 2, 44, 44);
  show();
  const endpoints = () => {
    const path = document.querySelector('.tour-connector path')!.getAttribute('d')!;
    const points = path.match(/-?[\d.]+/g)!.map(Number);
    return [points.slice(0, 2), points.slice(-2)];
  };
  const ring = document.querySelector<HTMLElement>('.tour-ring')!;
  const ringBottom = px(ring.style.top) + px(ring.style.height);
  expect(px(card().style.top)).toBeGreaterThan(ringBottom);
  const portraitGap = px(card().style.top) - ringBottom;
  expect(portraitGap).toBeGreaterThan(40);
  expect(portraitGap).toBeLessThanOrEqual(64);
  const [tip, base] = endpoints();
  expect(tip[0]).toBe(rect.left + rect.width / 2);
  expect(tip[1]).toBeLessThanOrEqual(ringBottom);
  expect(base[1]).toBeGreaterThanOrEqual(px(card().style.top));
  Object.assign(window.visualViewport!, { height: 370, offsetTop: 100 });
  rect = new DOMRect(90, 370, 80, 40);
  tick(16);
  expect(px(card().style.top)).toBeGreaterThanOrEqual(100);
  expect(px(card().style.top) + 204).toBeLessThan(370);
  expect(px(ring.style.top) - px(card().style.top) - 202).toBeLessThan(portraitGap);
  expect(px(card().style.maxHeight)).toBeGreaterThanOrEqual(202);
  expect(endpoints()[0][1]).toBeGreaterThanOrEqual(px(ring.style.top));
  expect(endpoints()[0][1]).toBeLessThanOrEqual(rect.top);
  Object.assign(window.visualViewport!, { width: 780, height: 360, offsetTop: 0 });
  tick(32);
  rect = new DOMRect(500, 20, 200, 300);
  tick(48);
  const cardRight = px(card().style.left) + px(card().style.width);
  expect(cardRight).toBeLessThan(rect.left);
  expect(px(ring.style.left) - cardRight).toBeGreaterThan(40);
  expect(px(ring.style.left) - cardRight).toBeLessThanOrEqual(64);
  expect(endpoints()[0][0]).toBeGreaterThanOrEqual(px(ring.style.left));
  expect(endpoints()[0][1]).toBe(rect.top + rect.height / 2);
});

// jsdom has no Web Animations timeline. Track the active stroke transitions
// on each SVG element until the step cancels them.
function motionPreference(reduced: boolean) {
  vi.stubGlobal('matchMedia', (media: string) => ({
    matches: media === `(prefers-reduced-motion: ${reduced ? 'reduce' : 'no-preference'})`,
  }));
  const active = new Map<SVGElement, Set<{ from: number; to: number }>>();
  const previous = Object.getOwnPropertyDescriptor(SVGElement.prototype, 'animate');
  Object.defineProperty(SVGElement.prototype, 'animate', {
    configurable: true,
    value(this: SVGElement, frames: Keyframe[]) {
      const draws = active.get(this) ?? new Set<{ from: number; to: number }>();
      const draw = { from: Number(frames[0].strokeDashoffset), to: Number(frames[frames.length - 1].strokeDashoffset) };
      draws.add(draw);
      active.set(this, draws);
      return { cancel: () => draws.delete(draw) };
    },
  });
  return {
    draws: (path: SVGElement) => Array.from(active.get(path) ?? []),
    restore() {
      if (previous) Object.defineProperty(SVGElement.prototype, 'animate', previous);
      else Reflect.deleteProperty(SVGElement.prototype, 'animate');
    },
  };
}

it('draws once per step and keeps the same timeline while the target moves', () => {
  const motion = motionPreference(false);
  try {
    const view = show();
    const path = document.querySelector<SVGPathElement>('.tour-connector path')!;
    const start = path.getAttribute('d');
    const [first] = motion.draws(path);
    expect(first).toEqual({ from: 1, to: 0 });
    rect = new DOMRect(200, 150, 80, 40);
    tick(16);
    tick(32);
    expect(path.getAttribute('d')).not.toBe(start);
    expect(motion.draws(path)).toEqual([first]);
    expect(motion.draws(path)[0]).toBe(first);
    view.step(1);
    flush();
    expect(motion.draws(path)).toEqual([{ from: 1, to: 0 }]);
    expect(motion.draws(path)[0]).not.toBe(first);
    view.unmount();
    expect(motion.draws(path)).toEqual([]);
  } finally {
    motion.restore();
  }
});

it('shows a static connector immediately on every step with reduced motion', () => {
  const motion = motionPreference(true);
  try {
    const view = show();
    const path = document.querySelector<SVGPathElement>('.tour-connector path')!;
    for (const step of [0, 1]) {
      view.step(step);
      expect(path).toBeVisible();
      expect(path.getAttribute('d')).toBeTruthy();
      expect(motion.draws(path)).toEqual([]);
    }
  } finally {
    motion.restore();
  }
});

it('keeps oversized targets usable by moving the scrollable card to the other edge', () => {
  Object.assign(window.visualViewport!, { width: 360, height: 420 });
  rect = new DOMRect(0, 0, 360, 420);
  show();
  expect(document.querySelector('.tour-connector path')).not.toHaveAttribute('d');
  const before = px(card().style.top);
  fireEvent.click(button('Move tour'));
  tick(16);
  expect(Math.abs(px(card().style.top) - before)).toBeGreaterThan(100);
  expect(px(card().style.maxHeight)).toBeLessThanOrEqual(210);
});

it.each([320, 390, 820, 1440])('centers a task action ring inside its full hit area at width %i', width => {
  Object.assign(window.visualViewport!, { width, height: 800 });
  rect = new DOMRect(width - 44, 500, 44, 44);
  show(target, true);
  for (const x of [width - 44, width - 88]) {
    rect = new DOMRect(x, 500, 44, 44);
    tick(16);
    const ring = document.querySelector<HTMLElement>('.tour-ring')!.style;
    expect(px(ring.left) + px(ring.width) / 2).toBe(x + 22);
    expect(px(ring.top) + px(ring.height) / 2).toBe(522);
    expect(px(ring.width)).toBeLessThanOrEqual(38);
    expect(px(ring.height)).toBe(px(ring.width));
    expect(blocked(x + 1, 501)).toBe(false);
    expect(blocked(x - 1, 501)).toBe(true);
    expect(document.querySelector('.tour-connector path')).toHaveAttribute('d');
  }
});
