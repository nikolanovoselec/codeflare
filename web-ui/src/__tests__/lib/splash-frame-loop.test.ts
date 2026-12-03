import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSplashFrameLoop, pointerFractions } from '../../lib/splash-cursor-logic';

describe('SplashCursor animation budget', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('maps first input after an idle resize using the current visible rectangle', () => {
    expect(pointerFractions({ left: 20, top: 40, width: 500, height: 250 }, 270, 165)).toEqual([0.5, 0.5]);
    expect(pointerFractions({ left: 20, top: 40, width: 1000, height: 500 }, 770, 415)).toEqual([0.75, 0.75]);
  });

  it.each([60, 120, 144])('bounds draws at %i Hz, stops after idle, and wakes on new input', (refreshRate) => {
    const callbacks = new Map<number, FrameRequestCallback>();
    let next = 0;
    let now = 0;
    vi.stubGlobal('performance', { now: () => now });
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      callbacks.set(++next, callback);
      return next;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => callbacks.delete(id));
    const draw = vi.fn(() => now);
    const clear = vi.fn();
    const loop = createSplashFrameLoop(draw, clear);
    const frame = (at = now + 1000 / refreshRate) => {
      now = at;
      const pending = [...callbacks.values()];
      callbacks.clear();
      for (const callback of pending) callback(now);
    };
    for (let i = 0; i < refreshRate; i++) {
      loop.wake();
      frame();
    }
    expect(draw.mock.calls.length).toBeGreaterThanOrEqual(45);
    for (const at of [now + 30, now + 100 / 3, now + 50]) {
      loop.wake();
      frame(at);
    }
    const draws = draw.mock.results.map(result => result.value);
    expect(draws.every((time, i) => i === 0 || time - draws[i - 1] >= 1000 / 60 - 1e-9)).toBe(true);
    expect(draw.mock.calls.length).toBeLessThanOrEqual(60);
    for (let i = 0; i < refreshRate * 3; i++) frame();
    expect(clear).toHaveBeenCalledOnce();
    expect(callbacks.size).toBe(0);
    const beforeWake = draw.mock.calls.length;
    loop.wake();
    for (let i = 0; i < 3; i++) frame();
    expect(draw.mock.calls.length).toBeGreaterThan(beforeWake);
    loop.stop();
    const beforeStop = draw.mock.calls.length;
    frame();
    expect(draw.mock.calls.length).toBe(beforeStop);
    expect(callbacks.size).toBe(0);
  });
});
