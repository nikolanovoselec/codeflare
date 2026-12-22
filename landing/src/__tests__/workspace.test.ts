import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import Workspace from '../components/Workspace.astro';
import { enhanceWorkspace } from '../scripts/workspace';
import { dom } from './_helpers/dom';

let html: string;
beforeAll(async () => {
  const container = await AstroContainer.create();
  html = await container.renderToString(Workspace);
});

const views = ['Vibe Mode', 'Code Mode', 'Anatomy', 'Tasks & Graphs', 'Dashboard', 'Mobile', 'VS Code'];
const phones = ['Chat', 'Tasks', 'Storage Browser'];

function gallery(narrow = false, reduced = false, portrait = false) {
  const root = dom(html).querySelector<HTMLElement>('[data-workspace]')!;
  const doc = root.ownerDocument;
  const win = doc.defaultView!;
  const buttons = Array.from(root.querySelectorAll<HTMLButtonElement>('nav button'));
  const dialog = root.querySelector('dialog')!;
  const links = () => Array.from(root.querySelectorAll<HTMLAnchorElement>('figure:not([hidden]) a[aria-label]:not([hidden])'));
  const key = (el: HTMLElement, key: string) => el.dispatchEvent(new win.KeyboardEvent('keydown', { key, bubbles: true }));
  function touch(type: string, clientX: number, clientY: number) {
    const event = new win.Event(type, { bubbles: true });
    const changedTouches = [{ clientX, clientY }];
    Object.assign(event, { changedTouches, touches: type === 'touchstart' ? changedTouches : [] });
    (links()[0] ?? root.querySelector('#ide')!).dispatchEvent(event);
  }
  function swipe(dx: number, dy = 0) {
    touch('touchstart', 210, 80);
    touch('touchend', 210 + dx, 80 + dy);
  }

  // happy-dom has no viewport, image decoder or animation timeline. Supply those
  // browser inputs and inspect the resulting links, live images and animations.
  const phone = Object.assign(new win.EventTarget(), { matches: narrow });
  const upright = Object.assign(new win.EventTarget(), { matches: portrait });
  const motion = Object.assign(new win.EventTarget(), { matches: reduced });
  function change(media: typeof phone, matches: boolean) {
    media.matches = matches;
    media.dispatchEvent(new win.Event('change'));
  }
  let intersect: (visible: boolean, ratio: number) => void;
  let elapsed = 0;
  const running = new Map<HTMLImageElement, { frames: Keyframe[]; timing: KeyframeAnimationOptions }>();
  Object.assign(win, {
    matchMedia: (query: string) => query.includes('reduced-motion') ? motion : query.includes('orientation') ? upright : phone,
    IntersectionObserver: class {
      constructor(private callback: IntersectionObserverCallback) {}
      observe(target: Element) {
        intersect = (isIntersecting, intersectionRatio) => this.callback(
          [{ target, isIntersecting, intersectionRatio } as IntersectionObserverEntry], this as unknown as IntersectionObserver,
        );
      }
    },
  });
  Object.assign(win.HTMLImageElement.prototype, {
    animate(this: HTMLImageElement, frames: Keyframe[], timing: KeyframeAnimationOptions) {
      running.set(this, { frames, timing });
      return { get currentTime() { return elapsed; }, cancel: () => running.delete(this) };
    },
  });
  const blue = () => Array.from(root.querySelectorAll<HTMLImageElement>('figure img[aria-hidden="true"]'));
  function load(image: HTMLImageElement) { image.dispatchEvent(new win.Event('load')); }
  function background(hidden: boolean) {
    Object.defineProperty(doc, 'hidden', { value: hidden, configurable: true });
    doc.dispatchEvent(new win.Event('visibilitychange'));
  }
  background(false);
  enhanceWorkspace(root);
  return {
    doc, buttons, dialog, links, key, swipe, touch, blue, load, running, background,
    phoneViews: root.querySelector<HTMLElement>('[role="group"][aria-label="Mobile screenshots"]')!,
    visible: (visible: boolean, ratio = 1) => intersect(visible, ratio),
    portrait: (matches: boolean) => change(upright, matches),
    hint: () => root.querySelector<HTMLElement>('figure:not([hidden]) [data-rotate]:not([hidden])'),
    resize: (narrow: boolean) => change(phone, narrow),
    reduce: (reduced: boolean) => change(motion, reduced),
    time: (ms: number) => { elapsed = ms; },
  };
}

describe('Workspace photography (REQ-LANDING-001)', () => {
  it('offers every captioned full-size view without scripting', () => {
    const root = dom(html);
    expect(root.querySelector('nav')!.hidden).toBe(true);
    const photos = Array.from(root.querySelectorAll('figure'));
    expect(photos).toHaveLength(7);
    const urls = new Set<string>();
    for (const [i, photo] of photos.entries()) {
      expect(photo.hidden).toBe(false);
      expect(photo.querySelector('figcaption')?.textContent?.trim()).toBeTruthy();
      if (views[i] === 'VS Code') {
        expect(photo.querySelector('.ce-workbench')).not.toBeNull();
        continue;
      }
      const links = Array.from(photo.querySelectorAll<HTMLAnchorElement>('a[aria-label]'));
      expect(links).toHaveLength(views[i] === 'Mobile' ? 3 : 1);
      for (const [j, link] of links.entries()) {
        expect(link.hidden).toBe(false);
        expect(link.getAttribute('aria-label')).toContain(views[i] === 'Mobile' ? phones[j] : views[i]);
        const image = link.querySelector('img')!;
        expect(image.alt.length).toBeGreaterThan(20);
        expect(link.getAttribute('href')).toBe(image.getAttribute('src'));
        // A full-size capture must resolve three device pixels per layout pixel.
        const [width, height] = views[i] === 'Mobile' ? [412, 892] : [1280, 800];
        expect(image.width).toBeGreaterThanOrEqual(3 * width);
        expect(image.height).toBeGreaterThanOrEqual(3 * height);
        expect(image.width * height).toBe(image.height * width);
        urls.add(image.src);
      }
    }
    expect(urls.size).toBe(8);
    expect(root.querySelectorAll('figure img')).toHaveLength(8);
  });

  it('offers matching smaller sources for each theme without replacing full-size links', () => {
    const { visible, links, swipe } = gallery(true);
    visible(true);
    const candidates = (image: HTMLImageElement) => {
      const sources = (image.getAttribute('srcset') ?? '').split(', ').map(candidate => {
        const [url, width] = candidate.split(' ');
        return { url, width: parseInt(width, 10) };
      });
      expect(image.getAttribute('sizes')).toBeTruthy();
      expect(sources.at(-1)).toEqual({ url: image.getAttribute('src'), width: image.width });
      expect(sources[0].width).toBeLessThanOrEqual(480);
      expect(sources.some(source => source.width >= image.width / 2 && source.width < image.width)).toBe(true);
      expect(new Set(sources.map(source => source.url)).size).toBe(sources.length);
      return sources.map(source => source.width);
    };
    for (let i = 0; i < 8; i++) {
      const [link] = links();
      const [base, alternate] = link.querySelectorAll('img');
      expect(base.getAttribute('loading')).toBe('lazy');
      expect(candidates(base)).toEqual(candidates(alternate));
      expect(base.getAttribute('sizes')).toBe(alternate.getAttribute('sizes'));
      expect(link.href).toBe(base.src);
      swipe(-150);
    }
  });

  it('shuffles only PHONE twice on a visible portrait phone and clears the hint', ({ onTestFinished }) => {
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });
    const { visible, hint, links } = gallery(true, false, true);
    visible(true, 0.1);
    expect(hint()).toBeNull();
    visible(true);
    const label = hint()!;
    expect(label.getAttribute('aria-hidden')).toBe('true');
    expect(links()[0].getAttribute('aria-label')).toContain('Enlarge Vibe Mode');
    const phone = label.lastElementChild!;
    // Use predictable glyphs so an early random match cannot mask a timing error.
    const random = vi.spyOn(Math, 'random').mockReturnValue(0);
    onTestFinished(() => { random.mockRestore(); });
    vi.advanceTimersByTime(350);
    for (let pass = 0; pass < 2; pass++) {
      if (pass) {
        for (let i = 0; i < 60; i++) {
          vi.advanceTimersByTime(50);
          expect(phone.textContent).toBe('PHONE');
        }
      }
      // Same 27 scramble, 23 decrypt and 13 swap frames as the hero.
      for (let frame = 1; frame <= 63; frame++) {
        vi.advanceTimersByTime(50);
        expect(hint()).toBe(label);
        expect(label.firstElementChild?.textContent).toBe('ROTATE');
        if (frame <= 27) expect(phone.textContent).toBe('AAAAA');
      }
      expect(phone.textContent).toBe('PHONE');
    }
    vi.advanceTimersByTime(300);
    expect(hint()).toBeNull();
    visible(false);
    visible(true);
    expect(hint()).toBeNull();
  });

  it('dismisses the hint on rotation, reduced motion and zoom and skips portrait shots and the IDE', () => {
    const { visible, hint, portrait, reduce, links, dialog, buttons, swipe } = gallery(true);
    visible(true);
    expect(hint()).toBeNull();
    portrait(true);
    expect(hint()).not.toBeNull();
    portrait(false);
    expect(hint()).toBeNull();
    reduce(true);
    portrait(true);
    buttons[1].click();
    expect(hint()).toBeNull();
    reduce(false);
    expect(hint()).not.toBeNull();
    links()[0].click();
    expect(dialog.open).toBe(true);
    expect(hint()).toBeNull();
    dialog.close();
    expect(hint()).toBeNull();
    buttons[5].click();
    for (const name of phones) {
      expect(links()[0].getAttribute('aria-label')).toContain(name);
      expect(hint()).toBeNull();
      swipe(-160);
    }
    expect(buttons[6].getAttribute('aria-pressed')).toBe('true');
    expect(hint()).toBeNull();
  });

  it('keeps only the visible view selected after tapping Vibe and swiping across the wrap', () => {
    const { buttons, swipe, links } = gallery(true);
    const selected = () => buttons.filter(button => button.getAttribute('aria-pressed') === 'true');
    buttons[0].click();
    swipe(160);
    expect(links()).toHaveLength(0);
    expect(selected()).toEqual([buttons[6]]);
    swipe(160);
    expect(links()[0].getAttribute('aria-label')).toContain('Storage Browser');
    expect(selected()).toEqual([buttons[5]]);
    swipe(-160);
    swipe(-160);
    expect(links()[0].getAttribute('aria-label')).toContain('Vibe Mode');
    expect(selected()).toEqual([buttons[0]]);
  });

  it('moves between shots by button and keyboard, wrapping without losing focus', () => {
    const { buttons, links, key, doc } = gallery();
    expect(buttons.map((button) => button.textContent)).toEqual(views);
    expect(links()[0].querySelector('img')!.alt).toMatch(/Vibe/);
    buttons[1].click();
    expect(links()[0].querySelector('img')!.alt).toMatch(/Code Mode/);
    expect(buttons[1].getAttribute('aria-pressed')).toBe('true');
    key(buttons[1], 'End');
    expect(doc.activeElement).toBe(buttons[6]);
    expect(links()).toHaveLength(0);
    key(buttons[6], 'ArrowLeft');
    expect(doc.activeElement).toBe(buttons[5]);
    expect(links().map((link) => link.getAttribute('aria-label'))).toEqual(phones.map((name) => expect.stringContaining(name)));
    key(buttons[5], 'ArrowRight');
    key(buttons[6], 'ArrowRight');
    expect(links()).toHaveLength(1);
    expect(links()[0].querySelector('img')!.alt).toMatch(/Vibe/);
    expect(doc.activeElement).toBe(buttons[0]);
  });

  it('crosses the live editor by keyboard and swipe without opening zoom or activating phone controls', () => {
    const { visible, buttons, links, doc, key, swipe, phoneViews, dialog } = gallery(true);
    visible(true);
    buttons[5].click();
    phoneViews.querySelectorAll('button')[2].click();
    key(links()[0], 'ArrowRight');
    expect(doc.activeElement).toBe(buttons[6]);
    expect(buttons[6].getAttribute('aria-pressed')).toBe('true');
    expect(links()).toHaveLength(0);
    expect(phoneViews.hidden).toBe(true);
    expect(dialog.open).toBe(false);
    swipe(-150);
    expect(links()[0].getAttribute('aria-label')).toContain('Vibe Mode');
    swipe(150);
    swipe(150);
    expect(links()[0].getAttribute('aria-label')).toContain('Storage Browser');
  });

  it('lets visitors hold and enlarge either Anatomy label set even with reduced motion', () => {
    const { visible, buttons, links, doc, running, dialog, load, reduce } = gallery(true, true);
    visible(true);
    buttons[2].click();
    const link = links()[0];
    const group = doc.querySelector<HTMLElement>('[aria-label="Anatomy appearance"]')!;
    expect(group.hidden).toBe(false);
    const [auto, coral, blue] = group.querySelectorAll('button');
    blue.click();
    const [base, alternate] = link.querySelectorAll('img');
    load(alternate);
    expect(blue.getAttribute('aria-pressed')).toBe('true');
    link.click();
    expect(dialog.querySelector('img')!.src).toBe(alternate.src);
    dialog.close();
    reduce(false);
    expect(running.size).toBe(0);
    coral.click();
    link.click();
    expect(dialog.querySelector('img')!.src).toBe(base.src);
    dialog.close();
    auto.click();
    expect(running.size).toBe(1);
  });

  it('enlarges the selected view and restores its link on close', () => {
    const { buttons, links, dialog, doc } = gallery();
    buttons[5].click();
    for (const link of links()) {
      link.focus();
      link.click();
      expect(dialog.open).toBe(true);
      expect(dialog.querySelector('img')?.src).toBe(link.href);
      expect(dialog.querySelector('a')?.href).toBe(link.href);
      dialog.querySelector('button')!.click();
      expect(dialog.open).toBe(false);
      expect(doc.activeElement).toBe(link);
    }
  });

  it('ignores vertical scrolling and responds to a deliberate horizontal swipe', () => {
    const { links, swipe, touch } = gallery();
    swipe(-20, 170);
    touch('touchstart', 210, 80);
    touch('touchcancel', 60, 80);
    touch('touchend', 50, 80);
    expect(links()[0].querySelector('img')!.alt).toMatch(/Vibe/);
    swipe(-160, 10);
    expect(links()[0].querySelector('img')!.alt).toMatch(/Code Mode/);
    swipe(-160);
    expect(links()[0].getAttribute('aria-label')).toContain('Anatomy');
    swipe(160);
    swipe(160);
    swipe(160);
    expect(links()).toHaveLength(0);
    swipe(160);
    expect(links()).toHaveLength(3);
  });

  it('swipes through each phone in both directions under one Mobile selection', () => {
    const { buttons, links, swipe, phoneViews } = gallery(true);
    buttons[4].click();
    for (const name of phones) {
      swipe(-160);
      expect(links()).toHaveLength(1);
      expect(links()[0].getAttribute('aria-label')).toContain(name);
      expect(buttons[5].getAttribute('aria-pressed')).toBe('true');
      expect(phoneViews.querySelector('[aria-pressed="true"]')?.textContent?.trim()).toBe(name);
    }
    swipe(-160);
    expect(buttons[6].getAttribute('aria-pressed')).toBe('true');
    for (const name of [...phones].reverse()) {
      swipe(160);
      expect(links()[0].getAttribute('aria-label')).toContain(name);
    }
    swipe(160);
    expect(buttons[4].getAttribute('aria-pressed')).toBe('true');
  });

  it('reaches each phone without swiping and keeps the opener across a resize', () => {
    const { buttons, links, key, doc, resize, dialog, phoneViews } = gallery(true);
    expect(phoneViews.hidden).toBe(true);
    buttons[5].click();
    expect(phoneViews.hidden).toBe(false);
    const choices = Array.from(phoneViews.querySelectorAll('button'));
    expect(choices.map(button => button.textContent?.trim())).toEqual(phones);
    for (const i of [2, 0, 1]) {
      choices[i].click();
      expect(links()[0].getAttribute('aria-label')).toContain(phones[i]);
      expect(choices.map(button => button.getAttribute('aria-pressed'))).toEqual(phones.map((_, j) => String(i === j)));
    }
    buttons[5].click();
    expect(links()[0].getAttribute('aria-label')).toContain('Tasks');
    key(choices[1], 'ArrowLeft');
    expect(doc.activeElement).toBe(choices[0]);
    expect(links()[0].getAttribute('aria-label')).toContain('Chat');
    key(choices[0], 'ArrowRight');
    links()[0].focus();
    key(links()[0], 'ArrowRight');
    expect(links()[0].getAttribute('aria-label')).toContain('Storage Browser');
    expect(doc.activeElement).toBe(links()[0]);
    resize(false);
    expect(phoneViews.hidden).toBe(true);
    expect(links()).toHaveLength(3);
    const tasks = links()[1];
    tasks.click();
    resize(true);
    expect(phoneViews.hidden).toBe(false);
    dialog.close();
    expect(links()).toHaveLength(1);
    expect(links()[0]).toBe(tasks);
    expect(doc.activeElement).toBe(tasks);
  });

  it('loads one matching blue alternative per active shot, never for inactive phone siblings', () => {
    const { buttons, links, blue, visible, swipe } = gallery(true);
    expect(blue()).toHaveLength(0);
    visible(true);
    const urls = new Set<string>();
    for (let i = 0; i < 8; i++) {
      if (i) swipe(-150);
      expect(blue()).toHaveLength(i + 1);
      const [base, alternate] = links()[0].querySelectorAll('img');
      expect(alternate.alt).toBe('');
      expect([alternate.width, alternate.height]).toEqual([base.width, base.height]);
      expect(alternate.src).not.toBe(base.src);
      urls.add(alternate.src);
    }
    expect(urls.size).toBe(8);
    buttons[0].click();
    expect(blue()).toHaveLength(8);
  });

  it('sweeps the phones as one diagonal only when ready and never advances the product view', ({ onTestFinished }) => {
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });
    const { visible, buttons, blue, load, running, links } = gallery();
    buttons[5].click();
    visible(true);
    const layers = blue();
    expect(layers).toHaveLength(3);
    load(layers[1]);
    load(layers[0]);
    expect(running.size).toBe(0);
    load(layers[2]);
    expect(running.size).toBe(3);
    for (const { frames, timing } of running.values()) {
      expect(timing).toMatchObject({ duration: 10_000, iterations: Infinity });
      expect(frames.map((frame) => frame.offset)).toEqual([0, 0.24, 0.37, 0.75, 0.89, 1]);
      expect(frames[0].clipPath).not.toBe(frames[2].clipPath);
    }
    expect(new Set([...running.values()].map(({ frames }) => frames[0].clipPath)).size).toBe(3);
    vi.advanceTimersByTime(25_000);
    expect(links()).toHaveLength(3);
    expect(buttons[5].getAttribute('aria-pressed')).toBe('true');
    buttons[2].click();
    expect(running.size).toBe(0);
  });

  it('enlarges the dominant theme of each phone on the outward and return sweep', () => {
    const { visible, buttons, links, blue, load, dialog, time } = gallery();
    buttons[5].click();
    visible(true);
    blue().forEach(load);
    for (const ms of [3050, 8200]) {
      for (const i of [0, 2]) {
        time(ms);
        const link = links()[i];
        const expected = link.querySelectorAll('img')[i === 0 ? 1 : 0].src;
        link.click();
        expect(dialog.querySelector('img')!.src).toBe(expected);
        expect(dialog.querySelector('a')!.href).toBe(expected);
        dialog.close();
      }
    }
  });

  it('keeps reduced, hidden and offscreen views still, including late loads', () => {
    const { visible, reduce, background, running, blue, load, buttons } = gallery(false, true);
    visible(true);
    expect(blue()).toHaveLength(0);
    reduce(false);
    visible(false);
    load(blue()[0]);
    expect(running.size).toBe(0);
    visible(true);
    expect(running.size).toBe(1);
    background(true);
    expect(running.size).toBe(0);
    buttons[2].click();
    expect(blue()).toHaveLength(1);
    background(false);
    load(blue()[1]);
    expect(running.size).toBe(1);
    reduce(true);
    expect(running.size).toBe(0);
  });

  it('freezes the matching still for enlargement and full resolution on either hold', () => {
    const { visible, links, dialog, running, blue, load, time, doc } = gallery();
    visible(true);
    load(blue()[0]);
    const link = links()[0];
    const base = link.querySelector('img')!;
    for (const [ms, expected] of [[15_000, blue()[0]], [19_500, base]] as const) {
      time(ms);
      link.click();
      expect(running.size).toBe(0);
      expect(dialog.querySelectorAll('img')).toHaveLength(1);
      expect(dialog.querySelector('img')!.src).toBe(expected.src);
      expect(dialog.querySelector('img')!.hasAttribute('srcset')).toBe(false);
      expect(dialog.querySelector('img')!.alt).toBe(base.alt);
      expect(dialog.querySelector('a')!.href).toBe(expected.src);
      dialog.close();
      expect(doc.activeElement).toBe(link);
      expect(running.size).toBe(1);
    }
  });
});
