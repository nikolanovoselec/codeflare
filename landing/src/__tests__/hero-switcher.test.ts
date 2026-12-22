import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import HeroSwitcher from '../components/HeroSwitcher.astro';
import { enhanceHeroSwitcher } from '../scripts/hero-switcher';
import { dom } from './_helpers/dom';

let html: string;
beforeAll(async () => {
  const container = await AstroContainer.create();
  html = await container.renderToString(HeroSwitcher);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function mount(reduced = false) {
  const root = dom(html).querySelector<HTMLElement>('[data-hero-switcher]')!;
  const doc = root.ownerDocument;
  const { Event, EventTarget, KeyboardEvent } = doc.defaultView!;
  const motion = Object.assign(new EventTarget(), { matches: reduced });
  vi.stubGlobal('matchMedia', () => motion);
  let visible: (value: boolean) => void;
  vi.stubGlobal('IntersectionObserver', class {
    constructor(private callback: IntersectionObserverCallback) {}
    observe(target: Element) {
      visible = (isIntersecting) => this.callback(
        [{ target, isIntersecting } as IntersectionObserverEntry], this as unknown as IntersectionObserver,
      );
    }
  });
  const hide = (hidden: boolean) => {
    Object.defineProperty(doc, 'hidden', { value: hidden, configurable: true });
    doc.dispatchEvent(new Event('visibilitychange'));
  };
  hide(false);

  // Advance wall time independently from paint, including clicks between frames.
  vi.useFakeTimers({ toFake: ['performance'] });
  let nextFrame: FrameRequestCallback | undefined;
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    nextFrame = callback;
    return 1;
  });
  vi.stubGlobal('cancelAnimationFrame', () => { nextFrame = undefined; });
  const advance = (ms: number) => {
    vi.advanceTimersByTime(ms);
    const paint = nextFrame;
    nextFrame = undefined;
    paint?.(performance.now());
  };

  enhanceHeroSwitcher(root);
  visible!(true);
  const controls = root.querySelector<HTMLElement>('[role="group"]')!;
  expect(controls.hidden).toBe(false);
  const buttons = Array.from(controls.querySelectorAll('button'));
  expect(buttons.map(button => button.textContent?.trim())).toEqual(['Codeflare', 'Inference Mesh']);
  const [code, mesh] = buttons;
  const panels = buttons.map(button => doc.getElementById(button.getAttribute('aria-controls')!)!);
  const links = panels.map(panel => panel.querySelector('a')!);
  const expectSelected = (selected: HTMLButtonElement) => {
    buttons.forEach((button, index) => {
      expect(button.getAttribute('aria-pressed')).toBe(String(button === selected));
      expect(panels[index].hasAttribute('inert')).toBe(button !== selected);
      expect(panels[index].getAttribute('aria-hidden') === 'true').toBe(button !== selected);
    });
  };
  return { code, mesh, links, doc, motion, Event, KeyboardEvent, visible: visible!, hide, advance, expectSelected };
}

describe('Product hero switcher (REQ-LANDING-005)', () => {
  it('REQ-LANDING-001: keeps both products, proofs and links readable without JavaScript', () => {
    const root = dom(html);
    expect(root.querySelector<HTMLElement>('[role="group"]')!.hidden).toBe(true);
    const links = Array.from(root.querySelectorAll('a'));
    expect(links.map(link => link.getAttribute('href'))).toEqual([
      '#contact', 'https://github.com/nikolanovoselec/codeflare-inference-mesh',
    ]);
    const proofs = Array.from(root.querySelectorAll('[data-ft-typed]'));
    expect(proofs).toHaveLength(2);
    for (const element of [...links, ...proofs]) {
      expect(element.closest('[hidden], [inert], [aria-hidden="true"]')).toBeNull();
      expect(element.textContent?.trim()).toBeTruthy();
    }
  });

  it('gives each product ten seconds and exposes only its selected panel', () => {
    const { code, mesh, advance, expectSelected } = mount();
    expectSelected(code);
    advance(9999);
    expectSelected(code);
    advance(1);
    expectSelected(mesh);
    advance(9999);
    expectSelected(mesh);
    advance(1);
    expectSelected(code);
  });

  it('freezes at the actual click and resumes only the exact remainder', () => {
    const { code, mesh, advance, expectSelected } = mount();
    advance(3100);
    vi.advanceTimersByTime(7);
    code.click();
    expect(code.getAttribute('aria-description')).toMatch(/resume/i);
    advance(30000);
    expectSelected(code);
    code.click();
    expect(code.getAttribute('aria-description')).toMatch(/pause/i);
    advance(6892);
    expectSelected(code);
    advance(1);
    expectSelected(mesh);
  });

  it('selects immediately with a fresh interval and carries explicit pause across selections', () => {
    const { code, mesh, advance, expectSelected, hide, visible } = mount();
    advance(9000);
    mesh.click();
    expectSelected(mesh);
    advance(9999);
    expectSelected(mesh);
    mesh.click();
    code.click();
    expectSelected(code);
    hide(true);
    visible(false);
    hide(false);
    visible(true);
    advance(15000);
    expectSelected(code);
    code.click();
    advance(9999);
    expectSelected(code);
    advance(1);
    expectSelected(mesh);
  });

  it('counts only visible time even when document and viewport suspensions overlap', () => {
    const { code, mesh, advance, expectSelected, hide, visible } = mount();
    advance(2800);
    visible(false);
    advance(11000);
    expectSelected(code);
    hide(true);
    visible(true);
    advance(11000);
    expectSelected(code);
    hide(false);
    advance(7199);
    expectSelected(code);
    advance(1);
    expectSelected(mesh);
  });

  it('keeps the active CTA in place under pointer and keyboard interaction', () => {
    const { code, mesh, links, doc, Event, advance, expectSelected } = mount();
    advance(9900);
    links[0].dispatchEvent(new Event('pointerenter'));
    advance(15000);
    expectSelected(code);
    links[0].focus();
    links[0].dispatchEvent(new Event('pointerleave'));
    advance(15000);
    expectSelected(code);
    expect(doc.activeElement).toBe(links[0]);
    links[0].blur();
    advance(100);
    expectSelected(mesh);
    links[1].focus();
    advance(10000);
    expectSelected(mesh);
    expect(doc.activeElement).toBe(links[1]);
  });

  it('supports keyboard selection and stays manual under reduced motion, including live changes', () => {
    const { code, mesh, doc, motion, Event, KeyboardEvent, advance, expectSelected } = mount(true);
    advance(10000);
    expectSelected(code);
    code.focus();
    code.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expectSelected(mesh);
    expect(doc.activeElement).toBe(mesh);
    mesh.click();
    advance(10000);
    expectSelected(mesh);
    motion.matches = false;
    motion.dispatchEvent(new Event('change'));
    advance(10000);
    expectSelected(code);
    motion.matches = true;
    motion.dispatchEvent(new Event('change'));
    advance(10000);
    expectSelected(code);
    mesh.click();
    expectSelected(mesh);
  });
});
