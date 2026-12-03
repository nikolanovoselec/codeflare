import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSplashFrameLoop } from '../../lib/splash-cursor-logic';

describe('SplashCursor animation budget', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([60, 120, 144])('bounds draws at %i Hz, sleeps after the trail fades, and wakes on new input', (refreshRate) => {
    const callbacks = new Map<number, FrameRequestCallback>();
    let next = 0;
    let now = 0;
    vi.stubGlobal('performance', { now: () => now });
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      callbacks.set(++next, callback);
      return next;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => callbacks.delete(id));
    const draw = vi.fn();
    const clear = vi.fn();
    const loop = createSplashFrameLoop(draw, clear);
    const frame = () => {
      now += 1000 / refreshRate;
      const pending = [...callbacks.values()];
      callbacks.clear();
      for (const callback of pending) callback(now);
    };
    for (let i = 0; i < refreshRate; i++) {
      loop.wake();
      frame();
    }
    expect(draw.mock.calls.length).toBeGreaterThanOrEqual(55);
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
