import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { beforeAll, describe, expect, it } from 'vitest';
import Workspace from '../components/Workspace.astro';
import { enhanceWorkspace } from '../scripts/workspace';
import { dom } from './_helpers/dom';

let html: string;
beforeAll(async () => {
  const container = await AstroContainer.create();
  html = await container.renderToString(Workspace);
});

describe('Workspace photography (REQ-LANDING-001)', () => {
  it('offers every captioned full-size view without scripting', () => {
    const root = dom(html);
    const photos = Array.from(root.querySelectorAll('figure'));
    expect(photos).toHaveLength(6);
    for (const photo of photos) {
      const image = photo.querySelector('img')!;
      expect(image.alt.length).toBeGreaterThan(20);
      expect(image.width).toBeGreaterThan(1000);
      expect(image.height).toBeGreaterThan(1000);
      expect(photo.querySelector('a')?.getAttribute('href')).toBe(image.getAttribute('src'));
      expect(photo.querySelector('figcaption')?.textContent?.trim()).toBeTruthy();
      expect(photo.hidden).toBe(false);
    }
  });

  it('moves between shots by button and keyboard, wrapping without losing focus', () => {
    const root = dom(html);
    enhanceWorkspace(root);
    const buttons = Array.from(root.querySelectorAll('nav button')) as HTMLButtonElement[];
    const active = () => root.querySelector('figure:not([hidden]) img')!.getAttribute('alt');
    expect(active()).toMatch(/Vibe/);
    buttons[1].click();
    expect(active()).toMatch(/Code Mode/);
    expect(buttons[1].getAttribute('aria-pressed')).toBe('true');
    const { KeyboardEvent } = root.ownerDocument.defaultView!;
    buttons[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    expect(root.ownerDocument.activeElement).toBe(buttons.at(-1));
    expect(active()).toMatch(/mobile/i);
    buttons.at(-1)!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(active()).toMatch(/Vibe/);
    expect(root.querySelectorAll('figure:not([hidden])')).toHaveLength(1);
  });

  it('enlarges the selected view and restores its link on close', () => {
    const root = dom(html);
    enhanceWorkspace(root);
    const dialog = root.querySelector('dialog')!;
    const link = root.querySelector<HTMLAnchorElement>('figure:not([hidden]) a')!;
    link.focus();
    link.click();
    expect(dialog.open).toBe(true);
    expect(dialog.querySelector('img')?.src).toBe(link.href);
    dialog.querySelector('button')!.click();
    expect(dialog.open).toBe(false);
    expect(root.ownerDocument.activeElement).toBe(link);
  });

  it('ignores vertical scrolling and responds to a deliberate horizontal swipe', () => {
    const root = dom(html);
    enhanceWorkspace(root);
    const { Event } = root.ownerDocument.defaultView!;
    const touch = (type: string, clientX: number, clientY: number) => {
      const event = new Event(type, { bubbles: true });
      Object.assign(event, { changedTouches: [{ clientX, clientY }] });
      root.querySelector('figure:not([hidden])')!.dispatchEvent(event);
    };
    touch('touchstart', 210, 80);
    touch('touchend', 190, 250);
    expect(root.querySelector('figure:not([hidden]) img')?.getAttribute('alt')).toMatch(/Vibe/);
    touch('touchstart', 210, 80);
    touch('touchend', 50, 90);
    expect(root.querySelector('figure:not([hidden]) img')?.getAttribute('alt')).toMatch(/Code Mode/);
  });
});
