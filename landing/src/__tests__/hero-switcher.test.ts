import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import HeroSwitcher from '../components/HeroSwitcher.astro';
import { enhanceHeroSwitcher } from '../scripts/hero-switcher';
import { dom } from './_helpers/dom';

const styles = readFileSync(new URL('../styles/global.css', import.meta.url), 'utf8');
let html: string;
beforeAll(async () => {
  const container = await AstroContainer.create();
  html = await container.renderToString(HeroSwitcher);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function applyStyles(doc: Document, width: number) {
  const view = doc.defaultView!;
  Object.defineProperty(view, 'innerWidth', { configurable: true, value: width });
  const style = doc.createElement('style');
  style.textContent = styles;
  doc.head.append(style);
  return view;
}

function mount(reduced = false, hash = '') {
  const root = dom(html, `https://codeflare.ch/${hash}`).querySelector<HTMLElement>('[data-hero-switcher]')!;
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
  const control = root.querySelector<HTMLButtonElement>('.hero-progress')!;
  const pause = root.querySelector<HTMLButtonElement>('[data-hero-pause]')!;
  expect(control.hidden).toBe(false);
  const line = control.querySelector('span')!;
  const panels = Array.from(root.querySelectorAll('header'));
  const [code, mesh] = panels;
  const links = panels.map(panel => panel.querySelector('a')!);
  const key = (key: string) => {
    control.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  };
  const expectSelected = (selected: HTMLElement) => {
    for (const panel of panels) {
      expect(panel.hasAttribute('inert')).toBe(panel !== selected);
      expect(panel.getAttribute('aria-hidden') === 'true').toBe(panel !== selected);
    }
  };
  return { control, pause, line, code, mesh, links, doc, motion, Event, key, visible: visible!, hide, advance, expectSelected };
}

describe('Product hero switcher (REQ-LANDING-020)', () => {
  it('REQ-LANDING-005: keeps both products, proofs and links readable without JavaScript', () => {
    const root = dom(html);
    for (const button of root.querySelectorAll('button')) expect(button.closest('[hidden]')).not.toBeNull();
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

  it.each([851, 980, 1024, 1440, 1920])('keeps desktop terminal rows at their content height at %ipx', width => {
    const root = dom(html);
    root.querySelector<HTMLElement>('.hero-progress')!.hidden = false;
    const view = applyStyles(root.ownerDocument, width);
    const panels = root.querySelectorAll('.hero-terminal');
    expect(panels).toHaveLength(2);
    for (const panel of panels) {
      const style = view.getComputedStyle(panel);
      expect(style.alignContent).toBe('start');
      expect(style.gridTemplateRows).toBe('auto auto');
    }
  });

  it.each([320, 435, 680, 768, 850])('matches both hero transcripts to the readable Mesh size at %ipx', width => {
    const root = dom(html);
    const view = applyStyles(root.ownerDocument, width);
    root.style.setProperty('--fs-small', '14px');
    const bodies = root.querySelectorAll('.hero-terminal .terminal-body');
    expect(bodies).toHaveLength(2);
    const [codeflare, mesh] = Array.from(bodies, body => view.getComputedStyle(body));
    expect(mesh.fontSize).toBe('14px');
    expect(codeflare.fontSize).toBe(mesh.fontSize);
    expect(codeflare.lineHeight).toBe(mesh.lineHeight);
  });

  it.each([320, 768, 1280])('REQ-LANDING-001: keeps the full fading capability stack at %ipx', width => {
    const root = dom(html);
    const view = applyStyles(root.ownerDocument, width);
    const kickers = root.querySelectorAll<HTMLElement>('[data-hero-kicker]');
    expect(kickers).toHaveLength(2);
    for (const kicker of kickers) {
      expect(view.getComputedStyle(kicker).whiteSpace).toBe('nowrap');
      const words = Array.from(kicker.querySelectorAll<HTMLElement>('[data-hero-kicker-word]'));
      const opacity = words.map(word => {
        const style = view.getComputedStyle(word);
        expect(style.display).not.toBe('none');
        return Number(style.opacity);
      });
      expect(opacity[0]).toBe(1);
      expect(opacity.at(-1)).toBe(0);
      opacity.slice(1).forEach((value, i) => expect(value).toBeLessThan(opacity[i]));
    }
  });

  it.each([320, 768, 850, 851, 1280])('sets spacing inputs for half the visible reel clearance at %ipx', width => {
    const root = dom(html);
    const view = applyStyles(root.ownerDocument, width);
    const panels = view.getComputedStyle(root.querySelector('.hero-panels')!);
    // Happy DOM has no layout engine. Resolve the reel's spacing inputs at a 16px root.
    const hero = view.getComputedStyle(root.querySelector('[data-hero-switcher]')!);
    const pitch = Number(hero.getPropertyValue('--kicker-pitch')) * Math.min(width * 0.0285, 12);
    const reserve = parseFloat(panels.getPropertyValue('--reel-gap'))
      + Number(panels.getPropertyValue('--kicker-steps')) * pitch;
    for (const kicker of root.querySelectorAll('[data-hero-kicker]')) {
      const words = Array.from(kicker.querySelectorAll<HTMLElement>('[data-hero-kicker-word]'));
      const visible = words.filter(word => Number(view.getComputedStyle(word).opacity) > 0);
      const top = Math.max(...visible.map(word => Number(word.style.getPropertyValue('--ticker-offset'))));
      expect(reserve - top * pitch).toBeCloseTo((44 + pitch) / 2);
      expect(reserve - (words.length - 1) * pitch).toBeGreaterThan(2);
    }
  });

  it('offers the 2px progress line and one play/pause button', () => {
    const { control, pause, line, doc, code, mesh } = mount();
    const view = applyStyles(doc, 390);
    expect(pause.getAttribute('aria-label')).toMatch(/pause/i);
    expect(doc.querySelectorAll('button')).toHaveLength(2);
    expect(pause.closest('[hidden]')).toBeNull();
    expect(pause.getAttribute('aria-controls')).toBe(control.getAttribute('aria-controls'));
    expect(control.textContent?.trim()).toBe('');
    expect(control.querySelector('svg, img')).toBeNull();
    expect(control.getAttribute('aria-label')).toMatch(/pause/i);
    expect(control.getAttribute('aria-controls')?.split(' ')).toEqual([code.id, mesh.id]);
    expect(view.getComputedStyle(control).position).toBe('absolute');
    expect(parseFloat(view.getComputedStyle(control).height)).toBeGreaterThanOrEqual(44);
    expect(view.getComputedStyle(line).height).toBe('2px');
    expect(view.getComputedStyle(code.parentElement!).display).toBe('grid');
    for (const panel of [code, mesh]) {
      expect(view.getComputedStyle(panel).gridArea).toMatch(/^1\s*\/\s*1(?:\s*\/|$)/);
    }
  });

  it.each([true, false])('follows product fragments without resuming playback (reduced: %s)', reduced => {
    const { code, mesh, doc, pause, advance, expectSelected } = mount(reduced, '#inference-mesh');
    const win = doc.defaultView!;
    const visit = (hash: string) => {
      win.location.hash = hash;
      win.dispatchEvent(new win.Event('hashchange'));
      advance(15_000);
    };
    expectSelected(mesh);
    if (!reduced) pause.click();
    visit('#codeflare');
    expectSelected(code);
    visit('#inference-mesh');
    expectSelected(mesh);
    visit('#operations');
    expectSelected(mesh);
  });

  it('gives each product ten seconds and exposes only its selected panel', () => {
    const { line, code, mesh, advance, expectSelected } = mount();
    expectSelected(code);
    advance(4910);
    expect(line.style.transform).toBe('scaleX(0.5)');
    advance(5000);
    expect(Number(line.style.opacity)).toBeCloseTo(0.5);
    advance(89);
    expectSelected(code);
    advance(1);
    expectSelected(mesh);
    expect(line.style.transform).toBe('scaleX(0)');
    advance(9999);
    expectSelected(mesh);
    advance(1);
    expectSelected(code);
  });

  it('keeps the single play/pause control in sync with the progress line', () => {
    const { control, pause, code, mesh, line, advance, expectSelected, doc } = mount();
    pause.focus();
    advance(3500);
    pause.click();
    const frozen = line.style.transform;
    advance(20000);
    expect(line.style.transform).toBe(frozen);
    expect(pause.getAttribute('aria-label')).toMatch(/resume/i);
    expect(control.getAttribute('aria-label')).toMatch(/resume/i);
    expect(doc.activeElement).toBe(pause);
    expectSelected(code);
    control.click();
    expect(pause.getAttribute('aria-label')).toMatch(/pause/i);
    advance(6499);
    expectSelected(code);
    advance(1);
    expectSelected(mesh);
    expect(doc.activeElement).toBe(pause);
  });

  it('freezes at the actual click and resumes only the exact remainder', () => {
    const { control, line, code, mesh, advance, expectSelected } = mount();
    advance(3100);
    vi.advanceTimersByTime(7);
    control.click();
    expect(control.getAttribute('aria-label')).toMatch(/resume/i);
    const frozen = line.style.transform;
    advance(30000);
    expectSelected(code);
    expect(line.style.transform).toBe(frozen);
    control.click();
    expect(control.getAttribute('aria-label')).toMatch(/pause/i);
    advance(6892);
    expectSelected(code);
    advance(1);
    expectSelected(mesh);
  });

  it('selects immediately with a fresh interval and carries explicit pause across selections', () => {
    const { control, code, mesh, key, advance, expectSelected, hide, visible } = mount();
    control.focus();
    advance(9000);
    key('End');
    expectSelected(mesh);
    advance(9999);
    expectSelected(mesh);
    control.click();
    key('Home');
    expectSelected(code);
    hide(true);
    visible(false);
    hide(false);
    visible(true);
    advance(25000);
    expectSelected(code);
    control.click();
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
    advance(25000);
    expectSelected(code);
    links[0].focus();
    links[0].dispatchEvent(new Event('pointerleave'));
    advance(25000);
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
    const { control, pause, line, code, mesh, doc, motion, Event, key, advance, expectSelected } = mount(true);
    advance(20000);
    expectSelected(code);
    expect(pause.hidden).toBe(true);
    expect(line.style.transform).toBe('scaleX(1)');
    expect(control.getAttribute('aria-label')).toMatch(/inference mesh/i);
    control.focus();
    key('ArrowRight');
    expectSelected(mesh);
    expect(doc.activeElement).toBe(control);
    expect(control.getAttribute('aria-label')).toMatch(/codeflare/i);
    key('ArrowLeft');
    expectSelected(code);
    control.click();
    advance(20000);
    expectSelected(mesh);
    motion.matches = false;
    motion.dispatchEvent(new Event('change'));
    expect(pause.hidden).toBe(false);
    expect(control.getAttribute('aria-label')).toMatch(/pause/i);
    advance(10000);
    expectSelected(code);
    motion.matches = true;
    motion.dispatchEvent(new Event('change'));
    advance(20000);
    expectSelected(code);
    control.click();
    expectSelected(mesh);
  });
});
