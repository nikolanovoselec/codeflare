import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSplashFrameLoop, createSplashSimulation } from '../../lib/splash-cursor-logic';

// Observe the splat coordinates sent to the shader; no GPU needed.
const { splats } = vi.hoisted(() => ({ splats: [] as number[][] }));
vi.mock('../../lib/webgl-utils', () => {
  const noop = () => {};
  const target = { attach: () => 0 };
  return {
    getWebGLContext: () => ({
      gl: { drawingBufferWidth: 500, drawingBufferHeight: 250, disable: noop, bindFramebuffer: noop,
        clearColor: noop, clear: noop, uniform1i: noop, uniform1f: noop, uniform3f: noop,
        uniform2f: (name: string, x: number, y: number) => { if (name === 'point') splats.push([x, y]); } },
      ext: { supportLinearFiltering: true, formatRGBA: {}, formatRG: {}, formatR: {} },
    }),
    compileShader: noop, initBlit: () => noop, createFBO: () => target,
    createDoubleFBO: () => ({ read: target, write: target, swap: noop }),
    resizeDoubleFBO: (_gl: unknown, buffer: unknown) => buffer,
    Program: class { uniforms = { point: 'point' }; bind = noop; },
    Material: class { setKeywords = noop; },
  };
});

describe('SplashCursor animation budget', () => {
  afterEach(() => { splats.length = 0; vi.unstubAllGlobals(); });

  it('places the first splat under the pointer after an idle resize', () => {
    const canvas = document.createElement('canvas');
    let width = 500;
    let height = 250;
    Object.defineProperties(canvas, { clientWidth: { get: () => width }, clientHeight: { get: () => height } });
    canvas.getBoundingClientRect = () => new DOMRect(20, 40, width, height);
    let callback: FrameRequestCallback | undefined;
    vi.stubGlobal('performance', { now: () => 0 });
    vi.stubGlobal('requestAnimationFrame', (draw: FrameRequestCallback) => { callback = draw; return 1; });
    vi.stubGlobal('cancelAnimationFrame', () => { callback = undefined; });
    const simulation = createSplashSimulation(canvas, {
      SIM_RESOLUTION: 128, DYE_RESOLUTION: 256, CAPTURE_RESOLUTION: 256, DENSITY_DISSIPATION: 3.5,
      VELOCITY_DISSIPATION: 2, PRESSURE: 0.1, PRESSURE_ITERATIONS: 20, CURL: 3, SPLAT_RADIUS: 0.2,
      SPLAT_FORCE: 6000, SHADING: true, COLOR_UPDATE_SPEED: 10, PAUSED: false,
      BACK_COLOR: { r: 0, g: 0, b: 0 }, TRANSPARENT: true,
    })!;
    try {
      simulation.start();
      callback?.(2000);
      width = 1000;
      height = 500;
      window.dispatchEvent(new MouseEvent('mousedown', { clientX: 770, clientY: 415 }));
      expect(splats).toEqual([[0.75, 0.25]]);
      expect(canvas.width / canvas.height).toBe(2);
      expect(canvas.width).toBe(Math.floor(1000 * (window.devicePixelRatio || 1)));
    } finally {
      simulation.destroy();
    }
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
    expect(draw.mock.calls.length).toBeLessThanOrEqual(60);
    for (const at of [now + 30, now + 100 / 3, now + 50]) {
      loop.wake();
      frame(at);
    }
    const draws = draw.mock.results.map(result => result.value);
    expect(draws.every((time, i) => i === 0 || time - draws[i - 1] >= 1000 / 60 - 1e-9)).toBe(true);
    now = Math.ceil(now);
    loop.wake();
    const idleAt = now + 2000;
    frame(idleAt - 1);
    expect(clear).not.toHaveBeenCalled();
    frame(idleAt);
    expect(clear).toHaveBeenCalledOnce();
    expect(callbacks.size).toBe(0);
    const beforeWake = draw.mock.calls.length;
    loop.wake();
    for (let i = 0; i < 3; i++) frame();
    expect(draw.mock.calls.length).toBeGreaterThan(beforeWake);
    const lateIdleAt = Math.ceil(now) + 2000;
    now = lateIdleAt - 2000;
    loop.wake();
    frame(lateIdleAt - 1);
    expect(clear).toHaveBeenCalledOnce();
    frame(lateIdleAt + 25);
    expect(clear).toHaveBeenCalledTimes(2);
    expect(callbacks.size).toBe(0);
    loop.wake();
    loop.stop();
    const beforeStop = draw.mock.calls.length;
    frame();
    expect(draw.mock.calls.length).toBe(beforeStop);
    expect(callbacks.size).toBe(0);
  });
});
