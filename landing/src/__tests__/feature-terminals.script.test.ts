/**
 * Behavioral DOM-integration tests for feature-terminals.ts.
 *
 * The script runs top-level code at import time (querySelectorAll + forEach),
 * so each test MUST build the fixture DOM and mock window.matchMedia BEFORE
 * importing the module.  vi.resetModules() ensures a clean import per case.
 * vi.useFakeTimers() drives the setTimeout-based type/hold/delete loop.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { Window } from 'happy-dom';
import InferenceMeshHero from '../components/InferenceMeshHero.astro';

// Use the default Node environment for Astro SSR, as in index-page.test.ts.
// Install the browser globals only for the animation tests, after rendering.
let meshHtml: string;
let browser: Window;
beforeAll(async () => {
  const container = await AstroContainer.create();
  meshHtml = await container.renderToString(InferenceMeshHero);
});

// The loop constants from the script — must match feature-terminals.ts exactly
// so that if the timing is changed the tests can catch stale values.
const TYPE_MS = 58;
const DELETE_MS = 32;
const HOLD_MS = 1700;
const GAP_MS = 360;
// Only the initial start is staggered, by 520ms per terminal.
const INITIAL_STAGGER_IDX0_MS = 1100;

function buildFixture(loop: string[]): { term: HTMLElement; typed: HTMLElement } {
  const term = document.createElement('div');
  term.setAttribute('data-ft-loop', JSON.stringify(loop));
  const typed = document.createElement('span');
  typed.setAttribute('data-ft-typed', '');
  // Mirror the server-rendered resting state (Astro renders loop[0] into the slot)
  // so the reduced-motion path (script no-ops) correctly leaves loop[0] in place.
  typed.textContent = loop[0];
  term.appendChild(typed);
  document.body.appendChild(term);
  return { term, typed };
}

function mockMatchMedia(prefersReducedMotion: boolean): void {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: vi.fn().mockReturnValue({
      matches: prefersReducedMotion,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }),
  });
}

beforeEach(() => {
  browser = new Window();
  vi.useFakeTimers();
  // The script schedules on window; route those timers through Vitest's clock.
  Object.defineProperty(browser, 'setTimeout', { value: globalThis.setTimeout });
  Object.defineProperty(browser, 'clearTimeout', { value: globalThis.clearTimeout });
  vi.stubGlobal('window', browser);
  vi.stubGlobal('document', browser.document);
  vi.stubGlobal('Event', browser.Event);
});

afterEach(async () => {
  vi.useRealTimers();
  vi.resetModules();
  vi.unstubAllGlobals();
  await browser.happyDOM.close();
});

describe('Mesh session footer (REQ-LANDING-005)', () => {
  it('REQ-LANDING-005 AC6: updates both simulated metrics every half second while selected', async () => {
    document.body.innerHTML = meshHtml;
    mockMatchMedia(false);
    const panel = document.querySelector('#inference-mesh')!;
    const readings = () => Array.from(panel.querySelectorAll('.tf-seg'), el => el.textContent?.trim());
    const initial = readings();
    expect(initial).toEqual(['First token: 1.7 s', '58 tokens/s']);
    await import('../scripts/agentfoot');
    panel.setAttribute('inert', '');
    vi.advanceTimersByTime(1500);
    expect(readings()).toEqual(initial);
    panel.removeAttribute('inert');
    for (let tick = 0; tick < 20; tick++) {
      const previous = readings();
      vi.advanceTimersByTime(500);
      const [latency, rate] = readings();
      expect(latency).toMatch(/^First token: 1\.\d s$/);
      expect(rate).toMatch(/^\d{2} tokens\/s$/);
      expect(latency).not.toBe(previous[0]);
      expect(rate).not.toBe(previous[1]);
    }
    expect(readings()).toEqual(initial);
  });

  it('settles the active Mesh terminal when motion is reduced and resumes once', async () => {
    document.body.innerHTML = meshHtml;
    const motion = Object.assign(new browser.EventTarget(), { matches: false });
    Object.defineProperty(window, 'matchMedia', { value: () => motion });
    const change = (matches: boolean) => {
      motion.matches = matches;
      motion.dispatchEvent(new browser.Event('change'));
    };
    const read = () => Array.from(document.querySelectorAll('[data-ft-typed], [data-mesh-latency], [data-mesh-rate]'), el => el.textContent);
    const initial = read();
    await import('../scripts/feature-terminals');
    await import('../scripts/agentfoot');
    vi.advanceTimersByTime(2900);
    expect(read()).not.toEqual(initial);
    change(true);
    expect(read()).toEqual(initial);
    vi.advanceTimersByTime(6000);
    expect(read()).toEqual(initial);
    change(false);
    vi.advanceTimersByTime(500);
    expect(document.querySelector('[data-mesh-rate]')?.textContent).toBe('60');
  });

  it('keeps the initial metrics under reduced motion', async () => {
    document.body.innerHTML = meshHtml;
    mockMatchMedia(true);
    const footer = document.querySelector('#inference-mesh .terminal-foot')!;
    const initial = footer.textContent;
    await import('../scripts/agentfoot');
    vi.advanceTimersByTime(3500);
    expect(footer.textContent).toBe(initial);
  });
});

describe('feature-terminals.ts (REQ-LANDING-001)', () => {
  it('REQ-LANDING-005 AC7: the rendered Mesh reel types every beat and loops back to its first command', async () => {
    // Use the real owning component, its Terminal/Transcript and serialized loop,
    // not a hand-built terminal that could pass while Mesh wiring is broken.
    document.body.innerHTML = meshHtml;
    const typed = document.querySelector<HTMLElement>('#inference-mesh [data-ft-typed]')!;
    expect(typed).not.toBeNull();
    const beats = ['Show GPU usage', 'Show token rate', 'List active nodes'];
    expect(typed.textContent).toBe(beats[0]);
    mockMatchMedia(false);
    // Force a non-identity shuffle. Each beat still plays once per cycle.
    const rng = vi.spyOn(Math, 'random').mockReturnValue(0);
    try {
      await import('../scripts/feature-terminals');
    } finally {
      rng.mockRestore();
    }
    expect(typed.textContent).toBe(beats[1]);

    let steps = 0;
    for (const next of [...beats.slice(2), beats[0], beats[1]]) {
      const frames: string[] = [];
      while (typed.textContent !== next && steps < 1000) {
        vi.advanceTimersToNextTimer();
        frames.push(typed.textContent ?? '');
        steps += 1;
      }
      expect(typed.textContent).toBe(next);
      expect(frames).toContain(''); // deletion completed before the next command
      expect(frames).toContain(next.slice(0, 1));
      expect(frames).toContain(next.slice(0, -1)); // actual typing, not whole-line swaps
    }
  });

  it('staggers terminal starts without lengthening the hold for later prompts', async () => {
    const first = buildFixture(['abc', 'xyz']);
    const second = buildFixture(['abc', 'xyz']);
    mockMatchMedia(false);
    await import('../scripts/feature-terminals');
    vi.advanceTimersByTime(INITIAL_STAGGER_IDX0_MS + HOLD_MS);
    expect(first.typed.textContent).toBe('ab');
    expect(second.typed.textContent).toBe('abc');
    vi.advanceTimersByTime(520);
    expect(second.typed.textContent).toBe('ab');
  });

  it('REQ-LANDING-001: types through the hold->delete->type cycle and mutates textContent at each phase', async () => {
    const loop = ['audit 41 calls', 'list approved models'];
    const { typed } = buildFixture(loop);
    mockMatchMedia(false);

    await import('../scripts/feature-terminals');

    // Before the initial stagger fires the typed slot holds the first command.
    expect(typed.textContent).toBe(loop[0]);

    // Fire the initial stagger for terminal at idx=0.
    vi.advanceTimersByTime(INITIAL_STAGGER_IDX0_MS);

    // The first step enters hold phase and schedules the next step after HOLD_MS.
    // Advance through hold into delete: the script deletes one char per DELETE_MS tick.
    const wordLen = loop[0].length;
    vi.advanceTimersByTime(HOLD_MS + wordLen * DELETE_MS + 50);

    // After full deletion the typed element must be shorter than the original word.
    expect(typed.textContent!.length).toBeLessThan(wordLen);

    // Advance through GAP_MS then type the second word char by char.
    const secondWordLen = loop[1].length;
    vi.advanceTimersByTime(GAP_MS + secondWordLen * TYPE_MS + 50);

    // The typed content must now be the second word (or a prefix of it that is
    // different from the first word), proving the loop advanced.
    expect(typed.textContent).not.toBe(loop[0]);
    expect(loop[1].startsWith(typed.textContent!)).toBe(true);
  });

  it('REQ-LANDING-001: textContent converges to the second loop word after a full type cycle', async () => {
    const loop = ['ab', 'cd'];
    const { typed } = buildFixture(loop);
    mockMatchMedia(false);

    await import('../scripts/feature-terminals');

    // Initial stagger + hold + delete 'ab' (2 chars) + gap + type 'cd' (2 chars).
    const totalMs =
      INITIAL_STAGGER_IDX0_MS + // initial stagger
      HOLD_MS + // hold phase
      2 * DELETE_MS + // delete 'a' then 'b'
      GAP_MS + // gap before typing
      2 * TYPE_MS + // type 'c' then 'd'
      200; // buffer

    vi.advanceTimersByTime(totalMs);

    expect(typed.textContent).toBe('cd');
  });

  it('REQ-LANDING-001: under prefers-reduced-motion the typed text is NOT mutated past the initial render', async () => {
    const loop = ['tail egress.log', 'audit 41 calls'];
    const { typed } = buildFixture(loop);
    mockMatchMedia(true); // reduced motion = true

    await import('../scripts/feature-terminals');

    // The script must bail out before registering any timers.
    // Advance well past every possible timeout — text must not change.
    vi.advanceTimersByTime(INITIAL_STAGGER_IDX0_MS + HOLD_MS + 10_000);

    // Under reduced motion the script does nothing — the slot must remain
    // exactly as the server rendered it (loop[0]).
    expect(typed.textContent).toBe(loop[0]);
  });

  it('REQ-LANDING-001: a terminal with an empty loop array is skipped (no mutation, no error)', async () => {
    // Empty loop must not crash and must leave the element untouched.
    const term = document.createElement('div');
    term.setAttribute('data-ft-loop', '[]');
    const typed = document.createElement('span');
    typed.setAttribute('data-ft-typed', '');
    typed.textContent = 'initial';
    term.appendChild(typed);
    document.body.appendChild(term);
    mockMatchMedia(false);

    await import('../scripts/feature-terminals');

    vi.advanceTimersByTime(INITIAL_STAGGER_IDX0_MS + HOLD_MS + 5_000);

    // Empty loop guard fires — element stays at its initial value.
    expect(typed.textContent).toBe('initial');
  });

  it('REQ-LANDING-001: a data-ft-once terminal (play-once mode) types through the run and rests on the final beat, no loop-back', async () => {
    const run = ['one', 'two', 'final'];
    const { typed } = buildFixture(run);
    // The engine's play-once mode (no live terminal uses it now that the hero
    // loops via data-ft-shuffle; this exercises the supported engine branch).
    (document.querySelector('[data-ft-loop]') as HTMLElement).setAttribute('data-ft-once', '');
    mockMatchMedia(false);

    await import('../scripts/feature-terminals');

    // Drain every scheduled timer. If once-mode looped, this never settles (vitest
    // throws on runaway timers); terminating at all is itself proof of no loop-back.
    vi.runAllTimers();

    // Play-once rests on the last beat, legible and final.
    expect(typed.textContent).toBe('final');
  });

  it('REQ-LANDING-001: a data-ft-shuffle terminal randomises the beat order (deterministic with a stubbed RNG)', async () => {
    const run = ['one', 'two', 'final'];
    const { typed } = buildFixture(run);
    const term = document.querySelector('[data-ft-loop]') as HTMLElement;
    term.setAttribute('data-ft-once', '');
    term.setAttribute('data-ft-shuffle', '');
    mockMatchMedia(false);
    // Fisher-Yates with Math.random()===0 maps ['one','two','final'] -> ['two','final','one'].
    const rng = vi.spyOn(Math, 'random').mockReturnValue(0);

    await import('../scripts/feature-terminals');

    // The shuffle runs at import time: the resting/initial beat is the shuffled
    // head ('two'), not the authored loop[0] ('one'). That divergence is the proof
    // the shuffle fired (a no-shuffle run would still read 'one' here).
    expect(typed.textContent).toBe('two');

    // Play-once still holds under shuffle: draining every timer terminates and
    // rests on the shuffled last beat ('one'), never looping back.
    vi.runAllTimers();
    expect(typed.textContent).toBe('one');

    rng.mockRestore();
  });

  it('REQ-LANDING-020: reserves the Hero frame at its tallest command across typing', async () => {
    const run = ['short', 'the tallest wrapped command', 'medium command'];
    const { term, typed } = buildFixture(run);
    const hero = document.createElement('div');
    hero.className = 'hero-terminal';
    hero.appendChild(term);
    document.body.appendChild(hero);
    term.setAttribute('data-ft-shuffle', '');
    mockMatchMedia(false);
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 900 });
    let heightScale = 1;
    const heights = new Map([
      [run[0], 100],
      [run[1], 140],
      [run[2], 120],
    ]);
    term.getBoundingClientRect = vi.fn(() => {
      const height = (heights.get(typed.textContent ?? '') ?? 80) * heightScale;
      return {
        height,
        width: 400,
        top: 0,
        left: 0,
        right: 400,
        bottom: height,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      };
    });
    const rng = vi.spyOn(Math, 'random').mockReturnValue(0.5);

    await import('../scripts/feature-terminals');

    expect(term.style.minHeight).toBe('140px');
    expect(typed.textContent).toBe(run[0]);
    vi.advanceTimersByTime(8_000);
    expect(term.style.minHeight).toBe('140px');

    const partialText = typed.textContent;
    heightScale = 2;
    window.dispatchEvent(new Event('resize'));
    expect(term.style.minHeight).toBe('140px');

    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 768 });
    window.dispatchEvent(new Event('resize'));
    expect(term.style.minHeight).toBe('280px');
    expect(typed.textContent).toBe(partialText);
    // Resizing back to desktop must release the taller phone reservation.
    heightScale = 1;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 });
    window.dispatchEvent(new Event('resize'));
    expect(term.style.minHeight).toBe('140px');
    expect(term.style.height).toBe('');
    expect(typed.textContent).toBe(partialText);
    rng.mockRestore();
  });

  it('REQ-LANDING-001: keeps shuffled non-Hero terminals intrinsically sized', async () => {
    const run = ['one', 'two', 'three'];
    const { term } = buildFixture(run);
    term.setAttribute('data-ft-shuffle', '');
    term.getBoundingClientRect = vi.fn(() => ({
      height: 140,
      width: 400,
      top: 0,
      left: 0,
      right: 400,
      bottom: 140,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }));
    mockMatchMedia(false);

    await import('../scripts/feature-terminals');

    expect(term.style.height).toBe('');
    expect(term.getBoundingClientRect).not.toHaveBeenCalled();
  });

  it('REQ-LANDING-001: a terminal with invalid JSON in data-ft-loop is skipped gracefully', async () => {
    const term = document.createElement('div');
    term.setAttribute('data-ft-loop', 'not-json');
    const typed = document.createElement('span');
    typed.setAttribute('data-ft-typed', '');
    typed.textContent = 'untouched';
    term.appendChild(typed);
    document.body.appendChild(term);
    mockMatchMedia(false);

    // Must not throw on import.
    await expect(import('../scripts/feature-terminals')).resolves.toBeDefined();

    vi.advanceTimersByTime(5_000);
    expect(typed.textContent).toBe('untouched');
  });
});
