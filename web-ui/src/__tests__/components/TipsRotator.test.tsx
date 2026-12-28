import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@solidjs/testing-library';
import { mdiCircleMultipleOutline, mdiLightbulbOutline } from '@mdi/js';
import { flush } from 'solid-js';
import TipsRotator from '../../components/TipsRotator';
import { isTouchDevice } from '../../lib/mobile';
import { fitTip } from '../../lib/tip-layout';

vi.mock('../../lib/mobile', () => ({ isTouchDevice: vi.fn() }));

const nextTip = () => screen.getByRole('button', { name: 'Next tip' });
const message = () => nextTip().querySelector('.dashboard-card__text')!.textContent!;

describe('TipsRotator', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(isTouchDevice).mockReturnValue(false);
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('REQ-AGENT-300: one Next tip button describes the current tip between the bulb and circles', () => {
    render(() => <TipsRotator />);
    const button = nextTip();
    expect(screen.getAllByRole('button')).toHaveLength(1);
    expect(button).toHaveAttribute('type', 'button');
    expect(button).toHaveAccessibleDescription(message());
    expect(button).not.toHaveTextContent(/Tips & Tricks|Welcome Back/);
    const icons = button.querySelectorAll('svg[aria-hidden="true"]');
    expect(icons).toHaveLength(2);
    expect(icons[0]).toHaveAttribute('width', '19');
    expect(icons[0].querySelector('path')).toHaveAttribute('d', mdiLightbulbOutline);
    expect(icons[1]).toHaveAttribute('width', '18');
    expect(icons[1].querySelector('path')).toHaveAttribute('d', mdiCircleMultipleOutline);
  });

  it.each([true, false])('REQ-AGENT-300: rotates every eligible short tip once per cycle (touch=%s)', touch => {
    vi.mocked(isTouchDevice).mockReturnValue(touch);
    render(() => <TipsRotator />);
    const button = nextTip();
    const cycle = Array.from({ length: touch ? 32 : 28 }, () => {
      const tip = message();
      expect(tip.length).toBeGreaterThanOrEqual(50);
      expect(tip.length).toBeLessThanOrEqual(80);
      expect(button).toHaveAccessibleDescription(tip);
      fireEvent.click(button);
      return tip;
    });
    expect(new Set(cycle).size).toBe(cycle.length);
    expect(message()).toBe(cycle[0]);
    expect(cycle).toContain('Ask your agent to outline a plan before it edits your project.');
    expect(cycle.includes('Tap Paste in the terminal to insert text from your clipboard.')).toBe(touch);
    expect(cycle.includes('Use the tiling button to view several terminals side by side.')).toBe(!touch);
  });

  it('REQ-GITHUB-331: advances once per 15 seconds, horizontal swipe or activation without moving focus', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.999);
    render(() => <TipsRotator />);
    const button = nextTip();
    button.focus();
    vi.advanceTimersByTime(14_999);
    expect(message()).toBe('Drag files into the Storage panel to upload them from your desktop.');
    vi.advanceTimersByTime(1);
    flush();
    expect(message()).toBe('Use the tiling button to view several terminals side by side.');
    const swipe = (x: number, y: number) => {
      fireEvent.touchStart(button, { touches: [{ clientX: 100, clientY: 100 }] });
      return fireEvent.touchEnd(button, { cancelable: true, changedTouches: [{ clientX: x, clientY: y }] });
    };
    // Only swipes cancel the browser's subsequent compatibility click.
    expect(swipe(80, 100)).toBe(true);
    expect(swipe(50, 200)).toBe(true);
    expect(swipe(20, 100)).toBe(false);
    expect(message()).toBe('Describe your idea in Vibe and ask for a prototype you can share.');
    expect(swipe(180, 90)).toBe(false);
    expect(message()).toBe('Switch between Vibe and Code without losing your conversation.');
    fireEvent.click(button);
    expect(message()).toBe('Tell your agent what to build and ask for a step-by-step guide.');
    expect(button).toHaveFocus();
  });

  it('REQ-GITHUB-331: exposes only the final message while glyphs resolve and stops rotation on unmount', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    vi.spyOn(Math, 'random').mockReturnValue(0.999);
    const { unmount } = render(() => <TipsRotator />);
    const button = nextTip();
    const final = 'Use the tiling button to view several terminals side by side.';
    fireEvent.click(button);
    vi.advanceTimersByTime(100);
    flush();
    expect(button).toHaveAccessibleDescription(final);
    expect(message()).not.toBe(final);
    expect(message().replace(/\S/g, '_')).toBe(final.replace(/\S/g, '_'));
    vi.advanceTimersByTime(4000);
    flush();
    expect(message()).toBe(final);
    fireEvent.click(button);
    unmount();
    vi.advanceTimersByTime(16_000);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('REQ-GITHUB-331: measured tip layout', () => {
  it('keeps fitting tips on one line and balances overflow by final glyph widths', () => {
    const text = 'WWW ii ii ii';
    const widths = Array.from(text, ch => ch === 'W' ? 5 : 2);
    for (const available of [40, 33]) {
      expect(fitTip(text, widths, available)).toEqual({ breakAt: -1, measure: 33, scale: 1 });
    }
    expect(fitTip(text, widths, 32)).toEqual({ breakAt: 3, measure: 16, scale: 1 });
    expect(fitTip(text, widths, 18)).toEqual({ breakAt: 3, measure: 16, scale: 1 });
  });

  it('fits a narrow or enlarged tip in two complete lines without dropping glyphs', () => {
    const text = 'Tip for zoom';
    const { breakAt, measure, scale } = fitTip(text, Array.from(text, () => 10), 60);
    expect(text[breakAt]).toBe(' ');
    const lengths = [text.slice(0, breakAt), text.slice(breakAt + 1)].map(line => line.length * 10 * scale);
    expect(Math.max(...lengths)).toBeCloseTo(measure);
    expect(measure).toBe(60);
  });
});
