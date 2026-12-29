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

const views = ['Anatomy', 'Dashboard', 'Vibe Mode', 'Code Mode', 'VS Code', 'Tasks & Graph', 'Guided Tours', 'Mobile'];
const phones = ['Chat', 'Tasks', 'Storage Browser'];
function cycleMs(name: string) {
  if (name === 'Guided Tours') return 14_000;
  if (name === 'Code Mode' || name === 'Mobile' || name === 'Storage Browser') return 38_000;
  return name === 'Dashboard' ? 26_000 : 22_000;
}

function gallery(narrow = false, reduced = false, portrait = false) {
  const root = dom(html, 'https://workspace.test/landing/').querySelector<HTMLElement>('[data-workspace]')!;
  const doc = root.ownerDocument;
  const win = doc.defaultView!;
  const dialog = root.querySelector('dialog')!;
  const links = () => Array.from(root.querySelectorAll<HTMLAnchorElement>('figure:not([hidden]) a[aria-label]:not([hidden])'));
  const key = (el: HTMLElement, key: string) => el.dispatchEvent(new win.KeyboardEvent('keydown', { key, bubbles: true }));
  function touch(type: string, clientX: number, clientY: number) {
    const event = new win.Event(type, { bubbles: true });
    const changedTouches = [{ clientX, clientY }];
    Object.assign(event, { changedTouches, touches: type === 'touchstart' ? changedTouches : [] });
    links()[0].dispatchEvent(event);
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
  const timeline = new Set<{ advance: (ms: number) => void }>();
  const moving = new Set<Element>();
  const cues = new Map<Element, { frames: Keyframe[]; timing: KeyframeAnimationOptions }>();
  const transitions = new Map<Element, Keyframe[]>();
  const running = new Map<HTMLImageElement, { frames: Keyframe[]; timing: KeyframeAnimationOptions }>();
  let paint: FrameRequestCallback | undefined;
  Object.assign(win, {
    requestAnimationFrame: (fn: FrameRequestCallback) => { paint = fn; return 1; },
    cancelAnimationFrame: () => { paint = undefined; },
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
  Object.assign(win.Element.prototype, {
    animate(this: Element, frames: Keyframe[], timing: KeyframeAnimationOptions) {
      // Browsers reject reversed keyframes before creating the animation.
      let last = 0;
      for (const { offset } of frames) {
        if (offset == null) continue;
        if (offset < last || offset > 1) throw new TypeError(`Invalid animation offset ${offset} after ${last}`);
        last = offset;
      }
      const image = this instanceof win.HTMLImageElement ? this : null;
      if (frames.some(frame => frame.opacity === 0) && this.matches('.comparison')) transitions.set(this, frames);
      cues.set(this, { frames, timing });
      moving.add(this);
      if (image) running.set(image, { frames, timing });
      let paused = false;
      const animation = {
        currentTime: 0,
        onfinish: null as (() => void) | null,
        cancel: () => { timeline.delete(animation); moving.delete(this); if (image) running.delete(image); },
        pause: () => { paused = true; moving.delete(this); },
        play: () => { paused = false; moving.add(this); },
        advance(ms: number) {
          if (paused || !timeline.has(animation)) return;
          animation.currentTime += ms;
          if (animation.currentTime >= Number(timing.duration) * (timing.iterations ?? 1) + (timing.endDelay ?? 0)) {
            timeline.delete(animation);
            animation.onfinish?.();
          }
        },
      };
      timeline.add(animation);
      return animation;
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
    buttons: Array.from(root.querySelectorAll<HTMLButtonElement>('nav button')),
    pause: root.querySelector<HTMLButtonElement>('button[aria-label="Pause automatic switching"]')!,
    doc, dialog, links, key, swipe, touch, blue, load, running, moving, cues, background, transitions,
    phoneViews: root.querySelector<HTMLElement>('[aria-label="Mobile screenshots"]')!,
    visible: (visible: boolean, ratio = 1) => intersect(visible, ratio),
    portrait: (matches: boolean) => change(upright, matches),
    hint: () => root.querySelector<HTMLElement>('figure:not([hidden]) [data-rotate]:not([hidden])'),
    resize: (narrow: boolean) => change(phone, narrow),
    reduce: (reduced: boolean) => change(motion, reduced),
    // Animations created at this boundary start at zero on the next tick.
    time: (ms: number) => { Array.from(timeline).forEach(animation => animation.advance(ms)); paint?.(ms); },
  };
}

describe('Workspace photography (REQ-LANDING-019)', () => {
  it('offers every captioned full-size view without scripting', () => {
    const root = dom(html);
    expect(root.querySelector('nav')!.hidden).toBe(true);
    const photos = Array.from(root.querySelectorAll('figure'));
    expect(photos).toHaveLength(views.length);
    const urls = new Set<string>();
    for (const [i, photo] of photos.entries()) {
      expect(photo.hidden).toBe(false);
      const caption = photo.querySelector('figcaption > span')!.textContent!.trim();
      expect(caption).not.toMatch(/session replay|Payment Reliability|Inference Mesh|EC2|waitlist|30 servers/i);
      expect(caption).toMatch([/Validator/, /memory/i, /chat/i, /terminal/i, /VS Code/, /dependencies/i, /tour.*Dashboard.*Vibe Mode/i, /phone/i][i]);
      const links = Array.from(photo.querySelectorAll<HTMLAnchorElement>('a[aria-label]'));
      expect(links).toHaveLength(views[i] === 'Mobile' ? 3 : 1);
      for (const [j, link] of links.entries()) {
        expect(link.hidden).toBe(false);
        expect(link.getAttribute('aria-label')).toContain(views[i] === 'Mobile' ? phones[j] : views[i]);
        const image = link.querySelector('img')!;
        expect(image.alt.length).toBeGreaterThan(20);
        expect(link.getAttribute('href')).toBe(image.getAttribute('src'));
        if (views[i] === 'Vibe Mode' || views[i] === 'Code Mode') {
          expect([image.width, image.height]).toEqual([1280, 912]);
          expect(photo.querySelector('figcaption a')?.getAttribute('href')).toBeTruthy();
          urls.add(image.src);
          continue;
        }
        // A full-size capture must resolve three device pixels per layout pixel.
        const [width, height] = views[i] === 'Mobile' ? [412, 892] : [1280, 800];
        expect(image.width).toBeGreaterThanOrEqual(3 * width);
        expect(image.height).toBeGreaterThanOrEqual(3 * height);
        expect(image.width * height).toBe(image.height * width);
        urls.add(image.src);
      }
    }
    expect(urls.size).toBe(10);
    expect(root.querySelectorAll('figure img')).toHaveLength(10);
  });

  it('links both full-frame Guided Tours with descriptive captions without scripting', () => {
    const photo = dom(html).querySelectorAll('figure')[views.indexOf('Guided Tours')];
    const coral = photo.querySelector<HTMLAnchorElement>('a[aria-label]')!;
    const blue = photo.querySelector<HTMLAnchorElement>('figcaption a')!;
    expect(coral.getAttribute('aria-label')).toMatch(/Manage a session/);
    expect(coral.querySelector('img')!.alt).toMatch(/Dashboard.*three-dot menu/i);
    expect(blue.hidden).toBe(false);
    expect(blue.textContent).toMatch(/Open VS Code.*Vibe Mode/i);
    const alternate = coral.querySelector('template')!.content.querySelector('img')!;
    expect(blue.getAttribute('href')).toBe(alternate.getAttribute('src'));
    expect(blue.getAttribute('href')).not.toBe(coral.getAttribute('href'));
    for (const image of [coral.querySelector('img')!, alternate]) {
      expect([image.width, image.height]).toEqual([3 * 1280, 3 * 800]);
    }
  });

  it('advances both Guided Tours every two seconds without moving the split', () => {
    const g = gallery();
    g.buttons[views.indexOf('Guided Tours')].click();
    const [link] = g.links();
    const slider = link.parentElement!.querySelector<HTMLElement>('[role=slider]')!;
    const moving = () => [...g.moving].filter(node => link.contains(node));
    expect(moving()).toHaveLength(0);
    g.visible(true);
    const targets = moving();
    const sides = link.querySelectorAll('[data-track]');
    expect(sides).toHaveLength(2);
    for (const side of sides) {
      const stations = targets.filter(node => side.contains(node));
      expect(stations).toHaveLength(7);
      for (const [i, station] of stations.entries()) {
        const { frames, timing } = g.cues.get(station)!;
        expect(timing.duration).toBe(14_000);
        expect(timing.iterations).toBe(Infinity);
        const visible = frames.findIndex(frame => frame.visibility === 'visible');
        expect(frames[visible].offset).toBeCloseTo(i / 7);
        expect(frames[visible].easing).toBe('step-end');
        expect(frames[visible + 1].offset).toBeCloseTo((i + 1) / 7);
        expect(frames[visible + 1].visibility).toBe('hidden');
      }
    }
    g.time(11_000);
    expect(slider.getAttribute('aria-valuenow')).toBe('50');
    g.background(true);
    expect(moving()).toHaveLength(0);
    g.background(false);
    expect(moving()).toEqual(targets);
    g.key(slider, 'ArrowRight');
    g.time(30_000);
    expect(g.links()[0]).toBe(link);
    expect(slider.getAttribute('aria-valuenow')).toBe('55');
    g.reduce(true);
    expect(moving()).toHaveLength(0);
    g.key(slider, 'Home');
    link.click();
    expect(slider.getAttribute('aria-valuenow')).toBe('0');
    expect(g.dialog.querySelectorAll('img:not([srcset])')).toHaveLength(2);
    expect(moving()).toHaveLength(0);
  });

  it('offers matching smaller sources for each theme without replacing full-size links', () => {
    const { visible, links, key } = gallery(true);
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
    for (let i = 0; i < 10; i++) {
      const [link] = links();
      const [base, alternate] = link.querySelectorAll('img');
      expect(base.getAttribute('loading')).toBe('lazy');
      expect(candidates(base)).toEqual(candidates(alternate));
      expect(base.getAttribute('sizes')).toBe(alternate.getAttribute('sizes'));
      expect(link.href).toBe(base.src);
      key(links()[0], 'ArrowRight');
    }
  });

  it('shuffles only PHONE once on a visible portrait phone and clears the hint', ({ onTestFinished }) => {
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });
    const { visible, hint, links, buttons } = gallery(true, false, true);
    buttons[3].click();
    visible(true, 0.1);
    expect(hint()).toBeNull();
    visible(true);
    const label = hint()!;
    expect(label.getAttribute('aria-hidden')).toBe('true');
    expect(links()[0].getAttribute('aria-label')).toContain('Vibe Mode');
    const phone = label.lastElementChild!;
    // Use predictable glyphs so an early random match cannot mask a timing error.
    const random = vi.spyOn(Math, 'random').mockReturnValue(0);
    onTestFinished(() => { random.mockRestore(); });
    vi.advanceTimersByTime(350);
    // Same 27 scramble, 23 decrypt and 13 swap frames as the hero.
    for (let frame = 1; frame <= 63; frame++) {
      vi.advanceTimersByTime(50);
      expect(hint()).toBe(label);
      expect(label.firstElementChild?.textContent).toBe('ROTATE');
      if (frame <= 27) expect(phone.textContent).toBe('AAAAA');
    }
    expect(phone.textContent).toBe('PHONE');
    vi.advanceTimersByTime(300);
    expect(hint()).toBeNull();
    visible(false);
    visible(true);
    expect(hint()).toBeNull();
  });

  it('dismisses the hint on rotation, reduced motion and zoom and skips portrait shots', () => {
    const { visible, hint, portrait, reduce, links, dialog, buttons, key } = gallery(true);
    visible(true);
    expect(hint()).toBeNull();
    buttons[1].click();
    portrait(true);
    expect(hint()).not.toBeNull();
    portrait(false);
    expect(hint()).toBeNull();
    reduce(true);
    portrait(true);
    buttons[3].click();
    expect(hint()).toBeNull();
    reduce(false);
    expect(hint()).not.toBeNull();
    links()[0].click();
    expect(dialog.open).toBe(true);
    expect(hint()).toBeNull();
    dialog.close();
    expect(hint()).toBeNull();
    buttons[0].click();
    for (const name of phones) {
      expect(links()[0].getAttribute('aria-label')).toContain(name);
      expect(hint()).toBeNull();
      key(links()[0], 'ArrowRight');
    }
    buttons[5].click();
    expect(hint()).not.toBeNull();
    portrait(false);
  });

  it('keeps the selected view on horizontal swipes in either direction', () => {
    const { buttons, swipe, links } = gallery(true);
    const selected = () => buttons.filter(button => button.getAttribute('aria-pressed') === 'true');
    expect(buttons.map(button => button.textContent)).toEqual(['Mobile', ...views.slice(0, -1)]);
    buttons[3].click();
    for (const dx of [160, -160]) {
      swipe(dx);
      expect(selected()).toEqual([buttons[3]]);
      expect(links()[0].getAttribute('aria-label')).toContain('Vibe Mode');
    }
  });

  it('moves between shots by button and keyboard, wrapping without losing focus', () => {
    const { buttons, links, key, doc } = gallery();
    expect(buttons.map((button) => button.textContent)).toEqual(views);
    expect(links()[0].getAttribute('aria-label')).toContain('Anatomy');
    buttons[3].click();
    expect(links()[0].querySelector('img')!.alt).toMatch(/Code Mode/);
    expect(buttons[3].getAttribute('aria-pressed')).toBe('true');
    key(buttons[3], 'End');
    expect(doc.activeElement).toBe(buttons[7]);
    expect(links().map((link) => link.getAttribute('aria-label'))).toEqual(phones.map((name) => expect.stringContaining(name)));
    key(buttons[7], 'ArrowLeft');
    expect(doc.activeElement).toBe(buttons[6]);
    expect(links()[0].getAttribute('aria-label')).toContain('Guided Tours');
    key(buttons[6], 'ArrowLeft');
    expect(doc.activeElement).toBe(buttons[5]);
    expect(links()[0].getAttribute('aria-label')).toContain('Tasks & Graph');
    key(buttons[5], 'ArrowRight');
    key(buttons[6], 'ArrowRight');
    key(buttons[7], 'ArrowRight');
    expect(links()).toHaveLength(1);
    expect(links()[0].getAttribute('aria-label')).toContain('Anatomy');
    expect(doc.activeElement).toBe(buttons[0]);
  });

  it('navigates to the VS Code photograph and wraps by keyboard', () => {
    const { visible, buttons, links, doc, key, phoneViews, dialog } = gallery(true);
    visible(true);
    buttons[4].click();
    key(links()[0], 'ArrowRight');
    expect(doc.activeElement).toBe(links()[0]);
    expect(buttons[5].getAttribute('aria-pressed')).toBe('true');
    expect(links()[0].getAttribute('aria-label')).toContain('VS Code');
    expect(phoneViews.hidden).toBe(true);
    expect(dialog.open).toBe(false);
    key(links()[0], 'ArrowRight');
    expect(links()[0].getAttribute('aria-label')).toContain('Tasks & Graph');
    key(links()[0], 'ArrowRight');
    expect(links()[0].getAttribute('aria-label')).toContain('Guided Tours');
    key(links()[0], 'ArrowRight');
    expect(links()[0].getAttribute('aria-label')).toContain('Chat');
    key(links()[0], 'ArrowLeft');
    expect(links()[0].getAttribute('aria-label')).toContain('Guided Tours');
    key(links()[0], 'ArrowLeft');
    expect(links()[0].getAttribute('aria-label')).toContain('Tasks & Graph');
  });

  it('keeps the editor deep link between Code Mode and Tasks across resizing', () => {
    const { doc, links, resize, key, buttons } = gallery();
    const win = doc.defaultView!;
    win.location.hash = '#ide';
    win.dispatchEvent(new win.Event('hashchange'));
    expect(links()[0].getAttribute('aria-label')).toContain('VS Code');
    resize(true);
    expect(links()[0].getAttribute('aria-label')).toContain('VS Code');
    key(links()[0], 'ArrowLeft');
    expect(links()[0].getAttribute('aria-label')).toContain('Code Mode');
    resize(false);
    key(buttons[3], 'ArrowRight');
    expect(links()[0].getAttribute('aria-label')).toContain('VS Code');
    key(buttons[4], 'ArrowRight');
    expect(links()[0].getAttribute('aria-label')).toContain('Tasks & Graph');
  });

  it.each([false, true])('plays the full gallery in navigation order and wraps with phone layout %s', narrow => {
    const { visible, load, links, time } = gallery(narrow);
    visible(true);
    const sequence = narrow ? [...phones, ...views.slice(0, -1)] : views;
    for (const name of sequence) {
      expect(links()[0].getAttribute('aria-label')).toContain(name);
      for (const link of links()) load(link.querySelector('img[aria-hidden]')!);
      expect(links()[0].closest('figure')!.querySelector('[role=slider]')!.getAttribute('aria-valuenow')).toBe('50');
      time(cycleMs(name));
    }
    expect(links()[0].getAttribute('aria-label')).toContain(sequence[0]);
  });

  it('fades in both selected and automatically advanced views unless motion is reduced', () => {
    const g = gallery();
    g.visible(true);
    const entry = () => g.transitions.get(g.links()[0].closest('.comparison')!)?.[0].opacity;
    g.buttons[2].click();
    expect(entry()).toBe(0);
    g.time(22_000);
    expect(g.links()[0].getAttribute('aria-label')).toContain('Code Mode');
    expect(entry()).toBe(0);
    g.reduce(true);
    g.transitions.clear();
    g.buttons[5].click();
    expect(g.transitions.size).toBe(0);
  });

  it('holds each full-resolution VS Code theme while enlarged and restores focus', () => {
    const { visible, buttons, links, dialog, doc, load, time } = gallery();
    buttons[4].click();
    visible(true);
    const [link] = links();
    const [light, dark] = link.querySelectorAll('img');
    expect(light.src).not.toBe(dark.src);
    load(dark);
    for (const [key, image] of [['End', light], ['Home', dark]] as const) {
      link.parentElement!.querySelector('[role=slider]')!.dispatchEvent(new doc.defaultView!.KeyboardEvent('keydown', { key }));
      link.click();
      time(30_000);
      expect(dialog.open).toBe(true);
      expect(dialog.contains(image)).toBe(true);
      expect(dialog.querySelector('[role=slider]')!.getAttribute('aria-valuenow')).toBe(key === 'End' ? '100' : '0');
      dialog.close();
      expect(doc.activeElement).toBe(link);
    }
  });

  it('offers a plain Anatomy caption and static zoom with reduced motion', () => {
    const { visible, links, dialog, running, time } = gallery(false, true);
    visible(true);
    const [link] = links();
    const caption = link.closest('figure')!.querySelector('figcaption')!;
    expect(caption.textContent).toContain('Validator');
    expect(caption.querySelector('button')).toBeNull();
    time(30_000);
    expect(links()[0]).toBe(link);
    link.click();
    expect(dialog.querySelector('img')!.src).toBe(link.querySelector('img')!.src);
    expect(running.size).toBe(0);
  });

  it('enlarges the selected view and restores its link on close', () => {
    const { buttons, links, dialog, doc } = gallery();
    buttons[7].click();
    for (const link of links()) {
      link.focus();
      link.click();
      expect(dialog.open).toBe(true);
      expect(dialog.querySelector('a:not([hidden])')).toBe(link);
      expect(dialog.querySelectorAll('a:not([hidden])')).toHaveLength(1);
      dialog.querySelector('button')!.click();
      expect(dialog.open).toBe(false);
      expect(doc.activeElement).toBe(link);
    }
  });

  it('ignores vertical scrolling and horizontal swipes', () => {
    const { links, swipe, touch } = gallery();
    swipe(-20, 170);
    touch('touchstart', 210, 80);
    touch('touchcancel', 60, 80);
    touch('touchend', 50, 80);
    expect(links()[0].getAttribute('aria-label')).toContain('Anatomy');
    swipe(-160, 10);
    swipe(160);
    expect(links()[0].getAttribute('aria-label')).toContain('Anatomy');
  });

  it('steps through each phone by keyboard under one Mobile selection', () => {
    const { buttons, links, key, phoneViews } = gallery(true);
    buttons[7].click();
    for (const [i, name] of phones.entries()) {
      key(links()[0], 'ArrowRight');
      expect(links()).toHaveLength(1);
      expect(links()[0].getAttribute('aria-label')).toContain(name);
      expect(buttons[0].getAttribute('aria-pressed')).toBe('true');
      expect(phoneViews.hidden).toBe(false);
      const subtitle = phoneViews.querySelector('[data-subtitle]')!.textContent!;
      expect(subtitle).not.toMatch(/Inference Mesh|GPU-03|EC2|rollback/i);
      expect(subtitle).toMatch([/Codeflare dashboard/i, /blocked/i, /files.*Code Mode/i][i]);
      if (i === 0) {
        expect(subtitle).toMatch(/\bstart\b/i);
        expect(subtitle).toMatch(/\bstop\b/i);
        expect(subtitle).toMatch(/switch between running sessions/i);
        expect(subtitle).toMatch(/choose.*Vibe Mode.*Code Mode/i);
      }
      expect(phoneViews.textContent).toContain(name);
      expect(phoneViews.textContent).toContain(`${i + 1} of 3`);
    }
    key(links()[0], 'ArrowRight');
    expect(buttons[1].getAttribute('aria-pressed')).toBe('true');
    for (const name of [...phones].reverse()) {
      key(links()[0], 'ArrowLeft');
      expect(links()[0].getAttribute('aria-label')).toContain(name);
    }
    key(links()[0], 'ArrowLeft');
    expect(buttons[7].getAttribute('aria-pressed')).toBe('true');
  });

  it('reaches each phone without swiping and keeps the opener across a resize', () => {
    const { buttons, links, key, doc, resize, dialog, phoneViews } = gallery(true);
    expect(phoneViews.hidden).toBe(false);
    expect(phoneViews.querySelectorAll('button')).toHaveLength(0);
    key(buttons[0], 'End');
    expect(doc.activeElement).toBe(buttons[7]);
    key(buttons[7], 'Home');
    for (const name of phones.slice(1)) {
      key(links()[0], 'ArrowRight');
      expect(links()[0].getAttribute('aria-label')).toContain(name);
      expect(doc.activeElement).toBe(links()[0]);
    }
    key(links()[0], 'ArrowLeft');
    expect(links()[0].getAttribute('aria-label')).toContain('Tasks');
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
    const { buttons, links, blue, visible, key } = gallery(true);
    expect(blue()).toHaveLength(0);
    visible(true);
    const urls = new Set<string>();
    for (let i = 0; i < 10; i++) {
      if (i) key(links()[0], 'ArrowRight');
      expect(blue()).toHaveLength(i + 1);
      const [base, alternate] = links()[0].querySelectorAll('img');
      expect(alternate.alt).toBe('');
      expect([alternate.width, alternate.height]).toEqual([base.width, base.height]);
      expect(alternate.src).not.toBe(base.src);
      urls.add(alternate.src);
    }
    expect(urls.size).toBe(10);
    buttons[0].click();
    expect(blue()).toHaveLength(10);
  });

  it('shares a manual diagonal across the three phones and holds the selected view', () => {
    const g = gallery();
    g.buttons[7].click();
    g.visible(true);
    const slider = g.links()[0].parentElement!.querySelector<HTMLElement>('[role=slider]')!;
    expect(g.links()).toHaveLength(3);
    g.key(slider, 'ArrowLeft');
    expect(slider.getAttribute('aria-valuenow')).toBe('45');
    g.time(cycleMs('Mobile') + 1_000);
    expect(g.links()).toHaveLength(3);
    g.buttons[0].click();
    expect(g.links()[0].parentElement!.querySelector('[role=slider]')!.getAttribute('aria-valuenow')).toBe('45');
  });

  it('renders both speakers as text in each active conversation theme', () => {
    const g = gallery();
    g.visible(true);
    const mobile = ['Clone codeflare-inference-mesh', 'Cloned on main'];
    for (const [index, exchanges] of [
      [5, [['Turn those tests into five tasks.', 'All five tasks are pending.'],
           ['Plan the VMware P-31 migration', 'No cutover until the pilot passes.']]],
      [7, [mobile, ['VMware P-31', 'Start with one VM.']]],
    ] as const) {
      g.buttons[index].click();
      g.time(2_000);
      const tracks = g.links()[0].querySelectorAll('[data-track]');
      exchanges.forEach(([question, reply], i) => {
        if (index === 7) expect(tracks[i].textContent).toContain(i ? 'VMware P-31 to EC2' : 'Inference Mesh');
        expect(tracks[i].textContent).toContain(question);
        expect(tracks[i].textContent).toContain(reply);
      });
    }
  });

  it('clears the mobile control guide before showing the draft and restores it only on reset', () => {
    const g = gallery();
    g.visible(true);
    g.buttons[7].click();
    g.key(g.links()[0].parentElement!.querySelector<HTMLElement>('[role=slider]')!, 'End');
    const [coral, blue] = g.links()[0].querySelectorAll('[data-track]');
    const guide = (side: Element) => side.querySelector<HTMLElement>('[aria-label="Chat controls"]')!;
    const draft = (side: Element) => Array.from(side.querySelectorAll('[data-input]'))
      .find(input => !input.closest('[hidden]'))?.textContent;
    expect(coral.textContent).toMatch(/Recent sessions.*Inference Mesh/is);
    expect(guide(blue).hidden).toBe(false);
    g.time(2_500);
    expect(guide(coral).hidden).toBe(false);
    expect(draft(coral)).toBeUndefined();
    expect(draft(blue)).toContain('VMware');
    g.time(1_270);
    expect(guide(coral).hidden).toBe(true);
    expect(draft(coral)).toBe('W');
    g.time(5_500);
    expect(draft(coral)).toBe('Where did we leave off? Check the latest commits and open issues.');
    g.time(cycleMs('Mobile') - 9_270);
    expect(guide(coral).hidden).toBe(false);
    expect(draft(coral)).toBeUndefined();
    expect(guide(blue).hidden).toBe(false);
  });

  it('follows Inference Mesh from Chat to fleet checks alongside the VMware pilot and separate checkout review', () => {
    const g = gallery();
    g.visible(true);
    g.buttons[7].click();
    const [chat, fleet, checkout] = g.links().map(link => link.querySelector('[data-track="coral"]')!);
    g.time(2_000);
    const panel = fleet.querySelector('[aria-label="Tasks"]')!;
    expect(panel.textContent).toMatch(/3 open · 2 done.*WARP.*In progress.*network.*In progress.*runtime.*In progress.*devices.*Complete.*agent.*Complete/s);
    g.time(11_000); // Read the diagnosis before the comparison is sent at 13.5s.
    expect(fleet.textContent).toMatch(/Check the entire fleet\. Read-only\..*6 enrolled.*5 reachable.*v\d+\.\d+\.\d+.*Strata.*llama\.cpp/s);
    expect(fleet.textContent).toMatch(/GPU-03 · Network.*Heartbeat \d+s ago.*Strata is ready locally.*router.*timed out/s);
    g.time(6_000);
    expect(chat.textContent).toMatch(/latest commits and open issues.*Strata.*No open issues.*GPU-03.*Check the entire fleet\. Read-only\./s);
    expect(fleet.textContent).toMatch(/Compare GPU-03 with GPU-02.*GPU-02 routes the Mesh subnet through WARP\. GPU-03 excludes it\./s);
    for (const link of g.links()) {
      const blue = link.querySelector('[data-track="blue"]')!;
      expect(blue.textContent).toMatch(/VMware P-31.*Start with one VM.*error rate/s);
      expect(blue.textContent).not.toContain('payment');
    }
    expect(checkout.textContent).toMatch(/A payment request timed out.*Check the payment first.*only charged once/s);
    const rollout = g.links()[2].querySelector('[data-track="blue"]')!;
    expect(checkout.textContent).toContain('retry.test.ts');
    expect(rollout.textContent).toContain('rollback.yml');
    expect(rollout.textContent).not.toContain('checkout.ts');
  });

  it('compares a server rollout with checkout recovery in the VS Code terminal', () => {
    const g = gallery();
    g.visible(true);
    g.buttons[4].click();
    const [fleet, checkout] = g.links()[0].querySelectorAll('[data-track]');
    expect(fleet.textContent).toContain('30 Linux servers');
    expect(checkout.textContent).toContain('checkout logs');
    for (const terminal of [fleet, checkout]) {
      const prompt = terminal.querySelector('[aria-label="Terminal prompt"]')!;
      expect(prompt.textContent!.length).toBeGreaterThan(10);
      expect(terminal.querySelector('[data-submit]')!.textContent).toBe('');
    }
    g.time(17_000);
    const [light, dark] = g.links()[0].querySelectorAll('[data-track]');
    expect(light.textContent).toMatch(/30 servers.*Canary:.*Roll out in batches:/s);
    expect(dark.textContent).toMatch(/payment request timed out.*idempotency key.*receipt/s);
    expect(dark.textContent).not.toContain('30 servers');
  });

  it('shows native session tools on all desktop headers and only dashboard actions outside sessions', () => {
    const g = gallery();
    const session = ['Profile', 'Knowledge Vault', 'VS Code IDE', 'Operators', 'Storage', 'Settings'];
    for (const index of [0, 1, 2, 3, 5]) {
      g.buttons[index].click();
      for (const side of g.links()[0].querySelectorAll('[data-track]')) {
        const header = side.querySelector('[aria-label="Workspace header"]')!;
        const actions = Array.from(header.querySelectorAll('svg[aria-label]'), icon => icon.getAttribute('aria-label'));
        expect(actions).toEqual(views[index] === 'Dashboard' ? ['Profile', 'Operators', 'Settings'] : session);
        expect(header.textContent).toContain(views[index] === 'Code Mode' ? 'Code Mode' : 'Vibe Mode');
        if (views[index] === 'Code Mode') expect(header.querySelector('[aria-label="Active terminal"]')?.textContent?.trim()).toBe('pi');
        else if (views[index] !== 'Dashboard') expect(header.textContent).toMatch(/Chat\s*Files/);
      }
    }
  });

  it('keeps the model and attachment available in expanded Anatomy, Vibe, Tasks and resumed Dashboard sessions', () => {
    const g = gallery();
    g.visible(true);
    for (const index of [0, 1, 2, 5]) {
      g.buttons[index].click();
      for (const side of g.links()[0].querySelectorAll('[data-track]')) {
        expect(side.querySelectorAll('[data-control="Model"]')).toHaveLength(index === 0 ? 2 : 1);
        expect(side.querySelectorAll('[data-control="Attach File"]')).toHaveLength(index === 0 ? 2 : 1);
      }
    }
  });

  it('shows all four workflow controls in each Vibe toolbar', () => {
    const g = gallery();
    g.visible(true);
    g.buttons[2].click();
    for (const side of g.links()[0].querySelectorAll('[data-track]')) {
      const labels = Array.from(side.querySelectorAll('svg title'), node => node.textContent);
      expect(labels).toEqual(['Tasks & Graphs', 'Validator', 'Loop', 'Goal']);
    }
  });

  it('types both Anatomy prompts from empty on every loop and holds them through the labels', () => {
    const g = gallery();
    g.visible(true);
    g.key(g.links()[0].parentElement!.querySelector<HTMLElement>('[role=slider]')!, 'End');
    const prompts = () => Array.from(g.links()[0].querySelectorAll('[data-track]'), side => side.querySelector('[data-control=Prompt]')!.textContent!.trim());
    const checkOpening = () => {
      expect(prompts()).toEqual(['', '']);
      g.time(100);
      expect(prompts()).toEqual(['A', 'I']);
    };
    checkOpening();
    g.time(900);
    const firstSecond = prompts();
    for (const text of firstSecond) {
      expect(text.length).toBeGreaterThanOrEqual(10);
      expect(text.length).toBeLessThanOrEqual(14);
    }
    g.time(7_000);
    const complete = prompts();
    expect(complete[0]).toMatch(/^A payment request timed out\..*gone through\?$/);
    expect(complete[1]).toMatch(/^Inventory VMware P-31.*read-only\.$/);
    complete.forEach((text, i) => expect(text.startsWith(firstSecond[i])).toBe(true));
    g.time(6_160);
    expect(prompts()).toEqual(complete);
    g.time(7_840);
    checkOpening();
  });

  it('paces long and short requests alike and continues the IDE reply into the next request', () => {
    const g = gallery();
    g.visible(true);
    for (const i of [4, 5, 7]) {
      g.buttons[i].click();
      const request = () => g.links()[0].querySelector('[data-track] [data-input]')!.textContent!;
      if (views[i] === 'Mobile') g.time(3_800); // Enter the session before measuring typing.
      const start = request();
      g.time(1_000);
      expect(request().length - start.length).toBeGreaterThanOrEqual(10);
      expect(request().length - start.length).toBeLessThanOrEqual(14);
    }
    g.buttons[4].click();
    const transcript = () => g.links()[0].querySelector('[data-track]')!.textContent!;
    g.time(5_100);
    expect(transcript()).toContain('Test the patch');
    expect(transcript()).not.toContain('confirm a rollback plan.');
    g.time(11_500);
    expect(transcript()).toContain('roll back if problems appear.');
    const finished = transcript();
    g.time(4_000);
    expect(transcript()).not.toBe(finished);
  });

  it('separates checkout concurrency from a VMware migration to EC2', () => {
    const g = gallery();
    g.visible(true);
    g.buttons[5].click();
    const [plan, preview] = g.links()[0].querySelectorAll('[data-track]');
    expect(plan.textContent).toContain('Charge accepted, response lost');
    expect(preview.textContent).toContain('Migration constraints');
    expect(plan.textContent).not.toContain('4 open · 1 done');
    expect(preview.textContent).toContain('4 open · 1 done');
    expect(plan.textContent).toContain('Concurrency tests');
    expect(plan.textContent).not.toContain('Landing zone');
    expect(preview.textContent).not.toContain('Retry contract');
    g.time(2_000);
    expect(preview.textContent).toContain('AWS Network Firewall');
    expect(preview.textContent).toMatch(/Landing zone.*In progress.*Security groups.*Waiting for #2.*Network Firewall.*Waiting for #3.*EC2 pilot.*Waiting for #4.*P-31 inventory.*Complete/s);
    expect(preview.textContent).not.toContain('0 open · 5 done');
    expect(plan.textContent).toMatch(/Retry contract.*Pending.*Idempotency keys.*Blocked/s);
    expect(plan.textContent).not.toContain('In progress');
  });

  it('shows whole Anatomy callouts as the split moves across their labels', () => {
    const g = gallery();
    g.visible(true);
    const slider = g.links()[0].parentElement!.querySelector<HTMLElement>('[role=slider]')!;
    const guide = (label: string) => g.links()[0].querySelector(`g[aria-label="${label}"]`)!;
    g.key(slider, 'End');
    expect(guide('Knowledge Vault').hasAttribute('hidden')).toBe(false);
    expect(guide('VS Code IDE').hasAttribute('hidden')).toBe(true);
    for (let i = 0; i < 4; i++) g.key(slider, 'ArrowLeft');
    expect(guide('Knowledge Vault').hasAttribute('hidden')).toBe(true);
    expect(guide('Dashboard').hasAttribute('hidden')).toBe(false);
    g.key(slider, 'Home');
    expect(guide('VS Code IDE').hasAttribute('hidden')).toBe(false);
  });

  it('does not allocate history rows for future Vibe steps or empty responses', () => {
    const g = gallery();
    g.visible(true);
    g.buttons[2].click();
    g.key(g.links()[0].parentElement!.querySelector<HTMLElement>('[role=slider]')!, 'End');
    const [coral,blue] = g.links()[0].querySelectorAll('[data-track]');
    const step = (side: Element, title: string) => Array.from(side.querySelectorAll('b')).find(b => b.textContent!.includes(title))!.parentElement!;
    g.time(2_000);
    expect(step(coral,'Deliver.').hasAttribute('hidden')).toBe(true);
    expect(step(blue,'Verify:').hasAttribute('hidden')).toBe(true);
    g.time(10_000);
    expect(step(coral,'Deliver.').hasAttribute('hidden')).toBe(false);
    expect(step(blue,'Verify:').hasAttribute('hidden')).toBe(false);
    const turns = [coral, blue].map(side => side.querySelector<HTMLElement>('[data-submit]')!);
    const replies = turns.map(turn => turn.nextElementSibling!);
    for (const reply of replies) expect(reply.hasAttribute('hidden')).toBe(true);

    // Both themes share the same clock. Measure from Send to the first visible text.
    g.time(Number(turns[0].dataset.submit) * 1000 - 12_000);
    for (const turn of turns) expect(turn.textContent!.trim()).not.toBe('');
    g.time(799);
    for (const reply of replies) {
      expect(reply.hasAttribute('hidden')).toBe(true);
      expect(reply.textContent).toBe('');
    }
    g.time(1_200 - 799);
    for (const reply of replies) {
      expect(reply.hasAttribute('hidden')).toBe(false);
      expect(reply.textContent!.trim().length).toBeGreaterThan(0);
    }
  });

  it('retains the five dependencies through the Tasks follow-up until reset', () => {
    const g = gallery();
    g.visible(true);
    g.buttons[5].click();
    g.key(g.links()[0].parentElement!.querySelector<HTMLElement>('[role=slider]')!, 'End');
    const tracks = [...g.links()[0].querySelectorAll('[data-track]')];
    const dependencies = (side: Element) => [...side.querySelectorAll('.dependencies .entry')]
      .filter(row => !row.closest('[hidden]')).map(row => row.textContent);
    g.time(12_500);
    const replies = tracks.map(dependencies);
    expect(replies[0]).toContain('5. Release sign-off: needs #4.');
    expect(replies[1]).toContain('5. EC2 pilot: needs #4.');
    for (const step of [1_500, 2_400, 5_560]) {
      g.time(step);
      expect(tracks.map(dependencies)).toEqual(replies);
    }
    for (const side of tracks) expect(side.querySelector('.next-task .sent')!.textContent).not.toBe('');
    g.time(40);
    expect(tracks.map(dependencies)).toEqual([[], []]);
  });

  it('uses the same Tasks composer for the opening and follow-up drafts', () => {
    const g = gallery();
    g.visible(true);
    g.buttons[5].click();
    for (const side of g.links()[0].querySelectorAll('[data-track]')) {
      const [first, follow] = side.querySelectorAll('[data-input]');
      expect(first.parentElement).toBe(follow.parentElement);
    }
  });

  it('guides Anatomy through the labels over a populated prompt', () => {
    const g = gallery();
    g.visible(true);
    const activeLabels = () => [...g.moving].filter(node => g.links()[0].contains(node))
      .map(node => node.getAttribute('aria-label')).filter(Boolean);
    const labels = ['Dashboard','Session switcher','Vibe / Code Mode','Knowledge Vault','Operators','Storage Browser','Settings',
      'Model','Tasks & Graphs','Validator','Loop','Goal','Context Usage','Conversations','Chat & History','Events',
      'Profile & Usage','VS Code IDE','Workspace Panel','File Browser','Prompt','Reasoning','Attach File','Send','Stop'];
    expect(activeLabels()).toEqual(expect.arrayContaining(labels));
    for (const side of g.links()[0].querySelectorAll('[data-track]')) {
      for (const guide of side.querySelectorAll('g[aria-label]')) {
        const label = guide.getAttribute('aria-label');
        expect(side.querySelector(`[data-control="${label}"]`), label!).not.toBeNull();
        expect(guide.textContent).toContain(label);
      }
    }
    g.time(5_000);
    expect(g.links()[0].textContent).toContain('A payment request timed out.');
    g.reduce(true);
    expect(activeLabels()).toHaveLength(0);
  });

  it('shows session actions and previews workspace modes and settings on blue', () => {
    const g = gallery();
    g.visible(true);
    g.buttons[1].click();
    for (const side of g.links()[0].querySelectorAll('[data-track]')) {
      const cues = [...g.moving].filter(node => side.contains(node)).map(node => node.textContent).join(' ');
      if (side.getAttribute('data-track') === 'coral') expect(cues).toMatch(/Rename.*Stop.*Kill.*Delete/s);
      else expect(cues).not.toMatch(/Rename|Stop|Kill|Delete/);
      if (side.getAttribute('data-track') === 'blue') {
        expect(cues).toMatch(/Vibe Mode.*Code Mode/s);

        const panels = [...g.moving].filter(node => side.contains(node) && node.getAttribute('role') === 'img');
        expect(panels.map(node => node.getAttribute('aria-label'))).toEqual(expect.arrayContaining([
          'GitHub Browser: repositories, visibility and size. Storage Browser: Temporary, Uploads, Vault and Workspace.',
          'Settings: Appearance, accent color, font and UI scale',
          'Session Defaults: Default workspace, Agent or VS Code, Terminal Experience, Fast Start and Agent Notifications',
        ]));
        expect(side.querySelector('[aria-label="Open Payment Reliability"]')).not.toBeNull();
      }
      expect(side.querySelector('button,input,a')).toBeNull();
      expect(cues).not.toContain('Are you sure?');
    }
  });

  it('shows memory consolidation after Stop on coral only', () => {
    const g = gallery();
    g.visible(true);
    g.buttons[1].click();
    const [coral,blue] = g.links()[0].querySelectorAll('[data-track]');
    expect(coral.textContent).toMatch(/Stop.*Memory consolidation pending.*Consolidating memory.*Shutting down/s);
    expect(blue.textContent).not.toContain('Shutting down');
    expect(blue.querySelector('[aria-label="Open Payment Reliability"]')).not.toBeNull();
  });

  it('opens the checkout session from Dashboard and shows both concurrency prerequisites', () => {
    const g = gallery();
    g.visible(true);
    g.buttons[1].click();
    const visibleCues = () => [...g.moving].filter(node => g.links()[0].contains(node));
    expect(visibleCues().some(node => node.getAttribute('aria-label') === 'Open Payment Reliability')).toBe(true);
    g.buttons[5].click();
    const rows = visibleCues().map(node => node.textContent);
    expect(rows.some(row => row?.includes('Concurrency tests') && row.includes('Waiting for #2, #3'))).toBe(true);
    expect(rows.some(row => row?.includes('Release sign-off') && row.includes('Waiting for #4'))).toBe(true);
  });

  it('starts with a populated user request and finishes typing it before the reply', () => {
    const g = gallery();
    g.visible(true);
    g.key(g.links()[0].parentElement!.querySelector<HTMLElement>('[role=slider]')!, 'End');
    for (const [index, start, end] of [
      [4, 'How would you roll out a patch', 'no tools.'],
      [5, 'Turn those tests into five tasks.', 'leave all five tasks pending.'],
      [7, 'Where did we leave off?', 'open issues.'],
    ] as const) {
      g.buttons[index].click();
      const link = g.links()[0];
      const mobile = views[index] === 'Mobile';
      if (mobile) {
        expect(link.textContent).not.toContain(start);
        g.time(7_500);
      }
      expect(link.textContent).toContain(start);
      expect(link.textContent).not.toContain(end);
      g.time(2_000);
      expect(link.textContent).toContain(end);
      g.time(cycleMs(views[index]) - (mobile ? 9_500 : 2_000));
      expect(link.textContent!.includes(start)).toBe(!mobile);
      expect(link.textContent).not.toContain(end);
    }
  });

  it('retains the prior conversation and command output through every session reset', () => {
    const g = gallery();
    g.visible(true);
    for (const [index, history] of [
      [2, ['What can you do?', 'three different calendars', 'a landing page for our launch',
        'I want to make a website.', 'first API call', 'Should we add llms.txt?']],
      [3, ['5 files changed', 'Use a short table.', 'HTTP/1.1 200 OK', 'CF-Cache-Status: HIT']],
      [7, ['Clone codeflare-inference-mesh', 'Cloned on main', 'P-31 inventory', 'shared disk']],
    ] as const) {
      g.buttons[index].click();
      const link = g.links()[0];
      g.key(link.parentElement!.querySelector<HTMLElement>('[role=slider]')!, 'Home');
      const persistent = (node: Node): string => {
        if (node.nodeType === 3) return node.textContent!;
        // Exclude delayed reveals, but not scrolling containers.
        if (node instanceof g.doc.defaultView!.Element && Number(node.getAttribute('data-at')) > 0) return '';
        return Array.from(node.childNodes, persistent).join('');
      };
      const checkOpening = () => {
        for (const excerpt of history) expect(persistent(link)).toContain(excerpt);
        if (views[index] !== 'Code Mode') return;
        const draft = link.querySelector('[data-track="coral"] [data-input]')!;
        expect(draft.textContent).toBe('');
        g.time(100);
        expect(draft.textContent).toBe('P');
        g.time(1_900);
        expect(draft.textContent).toMatch(/^Push all local changes/);
      };
      checkOpening();
      g.time(cycleMs(views[index]) - (views[index] === 'Code Mode' ? 2_000 : 0));
      checkOpening();
    }
  });

  it('drafts into the composer before submitting the same request to each history', () => {
    const g = gallery();
    g.visible(true);
    for (const button of g.buttons) {
      if (button.textContent!.trim() === 'Guided Tours') continue; // Full-frame photos, not conversations.
      button.click();
      g.key(g.links()[0].parentElement!.querySelector<HTMLElement>('[role=slider]')!, 'End');
      for (const link of g.links()) for (const side of link.querySelectorAll('[data-track]')) {
        const turns = side.querySelectorAll<HTMLElement>('[data-submit]');
        expect(turns.length).toBeGreaterThan(0);
        for (const turn of turns) {
          const at = Number(turn.dataset.submit);
          const input = side.querySelector(`[data-input][data-type="${at}"]`)!;
          const seek = (ms: number) => {
            g.time(ms);
            const texts = [input.textContent, turn.textContent];
            g.time(cycleMs(button.textContent!.trim()) - ms);
            return texts;
          };
          // The opening Anatomy draft types during the labels, then waits longer than the usual reading pause.
          const opening = button.textContent!.trim() === 'Anatomy' && turn === turns[0];
          const [partial, prior] = seek(opening ? 4_000 : at * 1000 - 1_800);
          expect(prior).toBe('');
          expect(partial!.length).toBeGreaterThan(0);
          const [draft, posted] = seek(at * 1000 + 50);
          expect(draft).toBe('');
          expect(seek(at * 1000 - 1490)).toEqual([posted, '']);
          expect(seek(at * 1000 - 20)).toEqual([posted, '']);
          expect(posted!.startsWith(partial!)).toBe(true);
          expect(posted!.length).toBeGreaterThan(partial!.length);
        }
      }
    }
  });

  it('continues every conversation in both themes during the last second', () => {
    const g = gallery();
    g.visible(true);
    for (const button of g.buttons) {
      if (button.textContent!.trim() === 'Guided Tours') continue; // Full-frame photos, not conversations.
      button.click();
      const name = button.textContent!.trim();
      const excerpts = () => g.links().flatMap(link => Array.from(link.querySelectorAll('[data-track]'), side => {
        if (name === 'Mobile') return side.querySelector('.next-phone, .phone-code .result')!.textContent!;
        if (name !== 'Code Mode') return side.textContent!;
        // Only the terminal commands count, never the elapsed clocks or spinners.
        return side.querySelector('.remedy .line:last-child, .tool.pending')!.textContent!;
      }));
      g.time(cycleMs(name) - 1_000);
      const before = excerpts();
      g.time(800);
      excerpts().forEach((text, i) => {
        if (name === 'Code Mode' || name === 'Mobile') expect(text.length, `${name} track ${i}`).toBeGreaterThan(before[i].length);
        else expect(text, `${name} track ${i}`).not.toEqual(before[i]);
      });
    }
  });

  it('runs only the visible workspace story and pauses it on demand', () => {
    const g = gallery();
    g.visible(true);
    for (const button of g.buttons) {
      button.click();
      for (const link of g.links()) {
        expect([...g.moving].some(node => link.contains(node))).toBe(true);
      }
      expect([...g.moving].some(node => node.closest('figure[hidden]'))).toBe(false);
      g.pause.click();
      expect([...g.moving].some(node => node.closest('.shot'))).toBe(false);
      g.pause.click();
    }
  });

  it('keeps focus on the incoming photo only when a timed change hides the focused link', () => {
    const { visible, links, doc, load, time, buttons } = gallery(true);
    visible(true);
    links()[0].focus();
    for (const name of ['Tasks', 'Storage Browser', 'Anatomy']) {
      load(links()[0].querySelector('img[aria-hidden]')!);
      time(cycleMs(links()[0].dataset.label!));
      expect(links()[0].getAttribute('aria-label')).toContain(name);
      expect(doc.activeElement).toBe(links()[0]);
    }
    buttons[1].focus();
    load(links()[0].querySelector('img[aria-hidden]')!);
    time(22_000);
    expect(links()[0].getAttribute('aria-label')).toContain('Dashboard');
    expect(doc.activeElement).toBe(buttons[1]);
  });

  it('switches from checkout files to a mobile Code review with agents above the prompt', () => {
    const g = gallery();
    g.visible(true);
    g.buttons[7].click();
    const [review, answer] = g.links()[2].querySelectorAll('[data-track]');
    const sessions = review.querySelector('[aria-label="Sessions"]')!;
    const runningSessions = sessions.querySelectorAll('[data-status="running"]');
    expect(runningSessions).toHaveLength(2);
    expect(sessions.querySelector('[aria-current="true"]')?.textContent).toMatch(/Checkout UX.*Vibe Mode/i);
    expect(runningSessions[1].textContent).toMatch(/Payment Retries.*Code Mode/i);
    expect(review.textContent).toMatch(/Review payment retries.*Review payment webhooks/s);
    const agents = review.querySelector('[aria-label="Agents"]')!;
    const active = () => Array.from(agents.children).filter(row => !row.hasAttribute('hidden'));
    g.time(14_000);
    expect(active()).toHaveLength(2);
    expect(active().map(row => row.textContent)).toEqual([
      expect.stringMatching(/spec-reviewer.*openai-codex/s),
      expect.stringMatching(/code-reviewer.*openai-codex/s),
    ]);
    const running = () => active().filter(row => row.querySelector('[data-spinner]'));
    g.time(5_000);
    expect(running()).toHaveLength(2);
    expect(active()[0].textContent).toContain('Ignore late failures after confirmation.');
    g.time(1_000);
    expect(active()[0].textContent).toMatch(/✓ spec-reviewer/);
    expect(running()).toHaveLength(1);
    expect(running()[0].textContent).toContain('code-reviewer');
    g.time(4_000);
    expect(running()).toHaveLength(1);
    expect(running()[0].textContent).toContain('Keep the same key after a timeout.');
    g.time(500);
    expect(active().map(row => row.textContent)).toEqual([
      expect.stringMatching(/✓ spec-reviewer/), expect.stringMatching(/✓ code-reviewer/),
    ]);
    g.time(1_499);
    expect(active()).toHaveLength(2);
    g.time(1);
    expect(active()).toHaveLength(0);
    expect(answer.querySelector('[aria-label="Agents"]')).toBeNull();
    expect(answer.textContent).toContain('EC2 pilot');
    expect(answer.textContent).toContain('roll back');
  });

  it('keeps checkout triage above the first mobile remediation edit through the cut', () => {
    const g = gallery();
    g.visible(true);
    g.buttons[7].click();
    g.key(g.links()[2].parentElement!.querySelector<HTMLElement>('[role=slider]')!, 'End');
    const phone = g.links()[2].querySelector('[data-track=coral]')!;
    const report = phone.querySelector('[aria-label="Checkout review: joint triage"]')!;
    g.time(25_900);
    expect(report.hasAttribute('hidden')).toBe(true);
    g.time(1_100);
    expect(report.hasAttribute('hidden')).toBe(false);
    expect(report.textContent).toMatch(/Retry.*original key.*Late failure.*paid/s);
    expect(phone.textContent).not.toContain('Starting remediation');
    g.time(5_500);
    expect(phone.textContent).toContain('Starting remediation');
    g.time(4_500);
    expect(report.hasAttribute('hidden')).toBe(false);
    expect(phone.textContent).toMatch(/joint triage.*Starting remediation.*status === 'paid'.*vitest run/s);
    g.time(1_000);
    expect(report.hasAttribute('hidden')).toBe(true);
    expect(phone.textContent).not.toContain('Starting remediation');
  });

  it('keeps Working on the terminal border separate from drafts and elapsed time', () => {
    const g = gallery();
    g.visible(true);
    for (const [screen, panel] of [[3, 0], [7, 2]]) {
      g.buttons[screen].click();
      g.time(views[screen] === 'Code Mode' ? 28_000 : 14_000);
      const borderText = () => Array.from(g.links()[panel].querySelectorAll('[aria-label="Terminal border status"]'), n => n.textContent);
      const before = borderText();
      g.time(100);
      borderText().forEach((text, i) => expect(text).not.toEqual(before[i]));
      const prompts = g.links()[panel].querySelectorAll('[aria-label="Terminal prompt"]');
      expect(prompts).toHaveLength(2);
      for (const prompt of prompts) {
        expect(prompt.textContent).not.toContain('Working');
        expect(prompt.textContent).toContain('▌');
        const activity = prompt.closest('[data-track]')!.querySelector('[aria-label="Terminal activity"]')!;
        const indicator = prompt.parentElement!.querySelector('[aria-label="Terminal border status"]')!;
        expect(indicator.textContent).toContain('Working');
        expect(prompt.contains(indicator)).toBe(false);
        expect(activity.textContent).not.toContain('Working');
        expect(activity.textContent).toMatch(/working.*\d+s/s);
        expect(prompt.contains(activity)).toBe(false);
      }
    }
  });

  it('shows context usage, model and session status as mobile terminal text in both themes', () => {
    const g = gallery();
    g.visible(true);
    g.buttons[7].click();
    g.time(14_000);
    for (const side of g.links()[2].querySelectorAll('[data-track]')) {
      const activity = side.querySelector('[aria-label="Terminal activity"]')!;
      expect(activity.textContent).toMatch(/\+ done.*working.*\d+s.*%.*\/500k/s);
      expect(side.querySelector('[aria-label="Active terminal"]')?.textContent?.trim()).toBe('pi');
      expect(side.textContent).toMatch(/openai-codex.*GPT-6.2 Sol.*loop.*validator.*MCP:/s);
    }
  });

  it('advances both live mobile terminal clocks and freezes them on pause', () => {
    const g = gallery();
    g.visible(true);
    g.buttons[7].click();
    const clocks = () => Array.from(g.links()[2].querySelectorAll('[aria-label="Terminal activity"]'), n => n.textContent);
    const indicators = () => Array.from(g.links()[2].querySelectorAll(
      '[data-track="coral"] [aria-label="Terminal border status"], .job:not([hidden]) [data-spinner]',
    ), node => node.textContent);
    g.time(14_000);
    const before = clocks();
    const initial = indicators();
    g.time(2_000);
    const spinning = indicators();
    expect(spinning).toHaveLength(3);
    spinning.forEach((value, i) => expect(value).not.toBe(initial[i]));
    const after = clocks();
    expect(after).toHaveLength(2);
    after.forEach((value, i) => {
      expect(value).toMatch(/working.*\d+s/s);
      expect(value).not.toBe(before[i]);
    });
    g.pause.click();
    g.time(3_000);
    expect(clocks()).toEqual(after);
    expect(indicators()).toEqual(spinning);
  });

  it('gives each phone a full cycle and reading pause before Anatomy', () => {
    const { visible, links, load, time, pause, moving } = gallery(true);
    visible(true);
    for (const name of phones) {
      const [link] = links();
      expect(link.getAttribute('aria-label')).toContain(name);
      load(link.querySelector('img[aria-hidden]')!);
      expect([...moving].some(node => link.contains(node))).toBe(true);
      time(5_000);
      pause.click();
      expect(pause.getAttribute('aria-label')).toMatch(/Resume/);
      time(25_000);
      expect(links()[0]).toBe(link);
      pause.click();
      time(cycleMs(name) - 5_001);
      expect(links()[0]).toBe(link);
      time(1);
    }
    expect(links()[0].getAttribute('aria-label')).toContain('Anatomy');
  });

  it('cancels stale advances on navigation, visibility changes and zoom', () => {
    const { visible, links, load, time, buttons, dialog, background, reduce } = gallery();
    visible(true);
    load(links()[0].querySelector('img[aria-hidden]')!);
    time(21_999);
    buttons[2].click();
    const [link] = links();
    load(link.querySelector('img[aria-hidden]')!);
    time(1);
    expect(links()[0]).toBe(link);
    visible(false);
    time(30_000);
    visible(true);
    background(true);
    time(30_000);
    background(false);
    expect(links()[0]).toBe(link);
    time(5_000);
    link.click();
    time(30_000);
    expect(dialog.querySelector('img')!.src).toBe(link.href);
    expect(dialog.contains(link)).toBe(true);
    dialog.close();
    reduce(true);
    time(30_000);
    expect(links()[0]).toBe(link);
  });

  it('opens each phone at the shared split and restores focus', () => {
    const g = gallery();
    g.buttons[7].click();
    g.visible(true);
    const slider = g.links()[0].parentElement!.querySelector<HTMLElement>('[role=slider]')!;
    for (const [index, link] of g.links().entries()) {
      link.click();
      expect(g.dialog.querySelector('a:not([hidden])')).toBe(link);
      for (const image of link.querySelectorAll('img')) expect(image.hasAttribute('srcset')).toBe(false);
      expect(slider.getAttribute('aria-valuenow')).toBe(index === 0 ? '50' : '45');
      if (index === 0) g.key(slider, 'ArrowLeft');
      expect([...g.moving].some(n => link.contains(n))).toBe(true);
      g.dialog.close();
      expect(g.doc.activeElement).toBe(link);
    }
  });

  it('keeps reduced, hidden and offscreen views still, including late loads', () => {
    const g = gallery(false, true);
    const playing = () => [...g.moving].some(node => node.closest('.shot'));
    g.visible(true);
    expect(playing()).toBe(false);
    g.reduce(false);
    g.visible(false);
    g.load(g.blue()[0]);
    expect(playing()).toBe(false);
    g.visible(true);
    expect(playing()).toBe(true);
    g.background(true);
    expect(playing()).toBe(false);
    g.buttons[4].click();
    expect(g.blue()).toHaveLength(1);
    g.background(false);
    expect(playing()).toBe(true);
    g.reduce(true);
    expect(playing()).toBe(false);
  });

  it('keeps every landscape replay moving at either enlarged split endpoint', () => {
    const g = gallery();
    g.visible(true);
    for (const button of g.buttons.slice(0, -1)) {
      button.click();
      const link = g.links()[0];
      const slider = link.parentElement!.querySelector<HTMLElement>('[role=slider]')!;
      for (const [key, theme] of [['Home', 'blue'], ['End', 'coral']]) {
        g.key(slider, key);
        link.click();
        const track = g.dialog.querySelector(`[data-track="${theme}"]`)!;
        const playing = () => [...g.moving].some(n => track.contains(n));
        expect(playing()).toBe(true);
        g.pause.click();
        expect(playing()).toBe(false);
        g.pause.click();
        g.time(30_000);
        expect(g.dialog.contains(link)).toBe(true);
        expect(playing()).toBe(true);
        g.dialog.close();
        expect(g.doc.activeElement).toBe(link);
      }
    }
  });
});

function demo(narrow = false, reduced = false) {
  const g = gallery(narrow, reduced);
  g.buttons[narrow ? 3 : 2].click();
  const link = g.links()[0];
  const figure = link.closest('figure')!;
  const slider = figure.querySelector<HTMLElement>('[role=slider]')!;
  const value = () => Number(slider.getAttribute('aria-valuenow'));
  const playing = () => [...g.moving].filter(node => link.contains(node));
  return { ...g, link, slider, figure, value, playing };
}

describe('Recorded workspace comparisons (REQ-LANDING-019)', () => {
  it.each([false, true])('centers the split on page load and history restoration with narrow layout %s', narrow => {
    const g = gallery(narrow);
    const win = g.doc.defaultView!;
    const slider = g.links()[0].parentElement!.querySelector<HTMLElement>('[role=slider]')!;
    expect(slider.getAttribute('aria-valuenow')).toBe('50');
    g.key(slider, 'End');
    g.background(true);
    g.background(false);
    expect(slider.getAttribute('aria-valuenow')).toBe('100');
    win.dispatchEvent(Object.assign(new win.Event('pageshow'), { persisted: true }));
    for (const control of g.doc.querySelectorAll('[role=slider]')) {
      expect(control.getAttribute('aria-valuenow')).toBe('50');
    }
    g.key(slider, 'ArrowLeft');
    expect(slider.getAttribute('aria-valuenow')).toBe('45');
  });

  it('shares a manual split across modes without timed movement or automatic navigation', () => {
    const g = demo();
    expect(g.value()).toBe(50);
    expect(g.figure.querySelector('button')).toBeNull();
    expect(g.slider.getAttribute('aria-label')).toMatch(/coral/i);
    g.visible(true);
    g.time(6_000);
    expect(g.value()).toBe(50);
    g.key(g.slider, 'Home');
    expect(g.value()).toBe(0);
    g.key(g.slider, 'End');
    expect(g.value()).toBe(100);
    g.key(g.slider, 'ArrowLeft');
    expect(g.value()).toBe(95);
    g.time(28_000);
    expect(g.links()[0]).toBe(g.link);
    g.buttons[3].click();
    expect(g.links()[0].closest('figure')!.querySelector('[role=slider]')!.getAttribute('aria-valuenow')).toBe('95');
  });

  it('moves the divider by swipe distance anywhere on a shot without navigating or opening zoom', () => {
    const g = demo(true);
    g.visible(true);
    const win = g.doc.defaultView!;
    g.link.getBoundingClientRect = () => new win.DOMRect(10, 0, 400, 285);
    Object.assign(g.link, { setPointerCapture: () => {} });
    const swipe = (x: number, dx: number, dy = 0, finish = 'pointerup') => {
      for (const [type, moved] of [['pointerdown', false], ['pointermove', true], [finish, true]] as const) {
        g.link.dispatchEvent(new win.PointerEvent(type, { bubbles: true, pointerId: 5, pointerType: 'touch',
          clientX: x + (moved ? dx : 0), clientY: 80 + (moved ? dy : 0) }));
      }
    };
    swipe(190, -120);
    expect(g.value()).toBe(20);
    g.link.dispatchEvent(new win.MouseEvent('click', { detail: 1, bubbles: true, cancelable: true }));
    expect(g.dialog.open).toBe(false);
    swipe(35, 40);
    expect(g.value()).toBe(30);
    swipe(160, -70, 125);
    swipe(240, -100, 0, 'pointercancel');
    expect(g.value()).toBe(30);
    expect(g.links()[0]).toBe(g.link);
    g.key(g.slider, 'Home');
    g.link.click();
    expect(g.dialog.open).toBe(true);
    swipe(170, 140);
    expect(g.value()).toBe(35);
    expect(g.dialog.open).toBe(true);
    g.dialog.close();
    expect(g.value()).toBe(35);
  });

  it.each([false, true])('opens either side centered and remembers the enlarged split on narrow layout %s', narrow => {
    const g = demo(narrow);
    g.visible(true);
    const win = g.doc.defaultView!;
    g.link.getBoundingClientRect = () => new win.DOMRect(0, 0, 400, 285);
    const click = (clientX: number) => g.link.dispatchEvent(new win.MouseEvent('click',
      { detail: 1, clientX, clientY: 140, bubbles: true, cancelable: true }));
    click(30);
    expect(g.dialog.open).toBe(true);
    expect(g.value()).toBe(50);
    g.dialog.close();
    expect(g.value()).toBe(50);
    click(370);
    expect(g.dialog.open).toBe(true);
    expect(g.value()).toBe(50);
    g.key(g.slider, 'ArrowLeft');
    g.dialog.close();
    click(30);
    expect(g.dialog.open).toBe(true);
    expect(g.value()).toBe(45);
    click(370);
    expect(g.value()).toBe(45);
  });

  it('separates touch drag and cancellation from tap, swipe and zoom', () => {
    const g = demo(true);
    g.visible(true);
    expect(g.value()).toBe(50);
    const win = g.doc.defaultView!;
    Object.assign(g.slider, { setPointerCapture: () => {} });
    g.link.getBoundingClientRect = () => new win.DOMRect(0, 0, 400, 285);
    const drag = (type: string, clientX: number) => g.slider.dispatchEvent(new win.PointerEvent(type,
      { bubbles: true, pointerId: 3, pointerType: 'touch', clientX }));
    drag('pointerdown', 200);
    drag('pointermove', 100);
    expect(g.value()).toBe(25);
    drag('pointercancel', 100);
    expect(g.value()).toBe(50);
    drag('pointerdown', 200);
    drag('pointermove', 160);
    drag('pointerup', 160);
    g.slider.click();
    expect(g.value()).toBe(40);
    expect(g.dialog.open).toBe(false);
    g.link.dispatchEvent(new win.MouseEvent('click', { clientX: 330, clientY: 142, bubbles: true, cancelable: true }));
    expect(g.value()).toBe(40);
    expect(g.dialog.open).toBe(true);
    g.resize(false);
    expect(g.value()).toBe(40);
    expect(g.dialog.contains(g.slider)).toBe(true);
    g.key(g.slider, 'ArrowRight');
    expect(g.value()).toBe(45);
    g.dialog.close();
    expect(g.doc.activeElement).toBe(g.link);
    expect(g.value()).toBe(45);
    g.swipe(-150);
    expect(g.links()[0]).toBe(g.link);
  });

  it('keeps automatic timing after a phone divider gesture and an ignored swipe', () => {
    const g = gallery(true);
    g.visible(true);
    const slider = g.links()[0].parentElement!.querySelector<HTMLElement>('[role=slider]')!;
    slider.focus();
    g.key(slider, 'ArrowLeft');
    g.swipe(-120);
    expect(g.links()[0].dataset.label).toBe('Chat');
    g.time(21_999);
    expect(g.links()[0].dataset.label).toBe('Chat');
    g.time(1);
    expect(g.links()[0].dataset.label).toBe('Tasks');
  });

  it('finishes both Vibe explanations before starting the requested work', () => {
    const g = demo();
    g.visible(true);
    g.time(12_000);
    const [coral, blue] = g.link.querySelectorAll('[data-track]');
    expect(coral.textContent).toContain('share the live link.');
    expect(blue.textContent).toContain('correctly identifies POST /users.');
    const answers = g.link.textContent;
    g.time(9_000);
    expect(g.link.textContent).not.toBe(answers);
    expect(coral.textContent).toContain('Build and publish');
    expect(coral.textContent).toContain('Join the waitlist');
    const submitted = blue.querySelector<HTMLElement>('[data-submit]')!;
    expect(submitted.hidden).toBe(false);
    expect(submitted.textContent).toContain('draft the missing index entries');
  });

  it('keeps typed text selectable without triggering a reveal, zoom or swipe', () => {
    const g = demo();
    g.visible(true);
    g.time(3_000);
    const prompt = g.link.querySelector('.reply [data-type]')!;
    expect(prompt.textContent).toMatch(/^We’ll/);
    expect(prompt.textContent).not.toContain('before I build anything.');
    const range = g.doc.createRange();
    range.setStart(prompt.firstChild!, 0);
    range.setEnd(prompt.firstChild!, 4);
    const selection = g.doc.getSelection()!;
    selection.addRange(range);
    g.doc.dispatchEvent(new g.doc.defaultView!.Event('selectionchange'));
    g.link.click();
    g.swipe(-160);
    g.time(23_000);
    expect(selection.toString()).toBe('We’l');
    expect(g.dialog.open).toBe(false);
    expect(g.value()).toBe(50);
    expect(g.links()[0]).toBe(g.link);
    selection.removeAllRanges();
    g.doc.dispatchEvent(new g.doc.defaultView!.Event('selectionchange'));
    g.time(4_000);
    expect(prompt.textContent).toContain('before I build anything.');
  });

  it('animates both text sessions only in view and preserves visible playback time', () => {
    const g = demo();
    expect(g.playing()).toHaveLength(0);
    g.visible(true);
    expect(g.link.textContent).not.toContain('Beginning of session');
    expect(g.link.textContent).toContain('Answer: Beginner: Vibe coding');
    expect(g.playing().some(node => node.textContent?.includes('Deliver.'))).toBe(true);
    expect(g.link.textContent).toContain('I want to make');
    expect(g.link.textContent).toContain('developer portal for our API');
    expect(g.link.querySelectorAll('img')).toHaveLength(2);
    g.time(10_000);
    g.pause.click();
    expect(g.playing()).toHaveLength(0);
    g.time(30_000);
    g.pause.click();
    g.visible(false);
    expect(g.playing()).toHaveLength(0);
    g.time(30_000);
    g.visible(true);
    g.background(true);
    expect(g.playing()).toHaveLength(0);
    g.time(30_000);
    g.background(false);
    g.time(11_999);
    expect(g.links()[0]).toBe(g.link);
    g.time(1);
    expect(g.links()[0]).not.toBe(g.link);
    expect(g.playing()).toHaveLength(0);
    const code = g.links()[0];
    const output = [...g.moving].filter(node => code.contains(node)).map(node => node.textContent).join(' ');
    expect(output).toContain('Review Chat font startup');
    const footer = code.querySelector('[role=group][aria-label=Agents]')!;
    expect(footer.textContent).toContain('Review first-paint acceptance criteria');
    expect(footer.textContent).toContain('Monitor PR #1813 CI');
    expect(footer.textContent).not.toContain('Running in background');
    expect(footer.textContent).not.toContain('git push');
    g.time(9_000);
    expect(code.querySelector('[aria-label="Terminal prompt"]')!.textContent).toContain(
      'Push all local changes, get reviews and CI green, update PR and merge to main once everything is ready',
    );
    expect(code.textContent).toContain('HTTP/1.1 200 OK');

    const rows = () => Array.from(footer.children).filter(row => !row.hasAttribute('hidden'));
    g.time(5_300);
    expect(code.textContent).toContain('develop -> develop');
    expect(code.textContent).toContain('Three reviewers and CI in parallel.');
    expect(rows()).toHaveLength(0);
    g.time(3_500);
    expect(rows()).toHaveLength(4);
    expect(rows().map(row => row.textContent)).toEqual([
      expect.stringMatching(/ci-monitor.*openai-codex.*PR #1813/s),
      expect.stringMatching(/doc-updater.*openai-codex.*documentation/s),
      expect.stringMatching(/spec-reviewer.*openai-codex.*agents\.md/s),
      expect.stringMatching(/code-reviewer.*openai-codex.*prepare-client\.mjs/s),
    ]);
    g.time(1_500);
    expect(rows()[3].textContent).toContain('✓ code-reviewer');
    expect(rows().filter(row => row.querySelector('[data-spinner]'))).toHaveLength(3);
    g.time(5_000);
    expect(rows()).toHaveLength(4);
    expect(rows().every(row => !row.querySelector('[data-spinner]'))).toBe(true);
    expect(rows()[0].textContent).toContain('CI failed');
    g.time(1_000);
    expect(rows()).toHaveLength(4);
    g.time(500);
    expect(rows()).toHaveLength(0);
  });

  it('publishes the failed Host check in joint triage before beginning remediation', () => {
    const g = gallery();
    g.visible(true);
    g.buttons[3].click();
    const code = g.links()[0];
    g.key(code.parentElement!.querySelector<HTMLElement>('[role=slider]')!, 'End');
    const report = () => code.querySelector('[aria-label="PR boundary: joint triage"]')!;
    expect(report().textContent).toContain('Host tests');
    expect(report().textContent).toContain('acknowledged');
    expect(code.textContent).not.toContain('attempt.status = response.statusCode');
    g.time(14_500);
    expect(code.textContent).toContain('Launching review for PR #1813');
    expect(report().hasAttribute('hidden')).toBe(true);
    g.time(12_000);
    expect(report().hasAttribute('hidden')).toBe(false);
    expect(code.textContent).not.toContain('Starting remediation');
    g.time(3_000);
    expect(code.textContent).toContain('Starting remediation');
    g.time(3_000);
    expect(code.textContent).toMatch(/joint triage[\s\S]*Review remediation[\s\S]*attempt.status = response.statusCode/);
    expect(code.querySelector('[aria-label=Agents]')!.textContent).not.toContain('joint triage');
    g.time(4_500);
    expect(report().hasAttribute('hidden')).toBe(false);
    expect(code.textContent).toMatch(/attempt.status = response.statusCode[\s\S]*node --test/);
    g.time(1_000);
    expect(report().hasAttribute('hidden')).toBe(true);
    expect(code.textContent).not.toContain('Starting remediation');
  });

  it('keeps a prompt available under both terminals while output changes', () => {
    const g = gallery();
    g.visible(true);
    g.buttons[3].click();
    for (const elapsed of [0, 9_000, 12_000]) {
      g.time(elapsed);
      for (const side of g.links()[0].querySelectorAll('[data-track]')) {
        const prompt = side.querySelector('[aria-label="Terminal prompt"]')!;
        expect(prompt.textContent).toContain('▌');
        expect(g.moving.has(prompt)).toBe(false);
      }
    }
  });

  it('keeps manual posters usable with reduced motion', () => {
    const g = demo(false, true);
    g.visible(true);
    expect(g.playing()).toHaveLength(0);
    g.key(g.slider, 'Home');
    expect(g.value()).toBe(0);
    expect(g.link.querySelectorAll('img')).toHaveLength(2);
    g.reduce(false);
    expect(g.playing().length).toBeGreaterThan(0);
    g.reduce(true);
    expect(g.playing()).toHaveLength(0);
    expect(g.running.size).toBe(0);
    expect(g.link.querySelector('img')!.src).toBe(g.link.href);
    g.link.click();
    expect(g.dialog.open).toBe(true);
  });
});
