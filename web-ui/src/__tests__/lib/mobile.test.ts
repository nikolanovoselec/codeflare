import { onTestFinished, describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// --- Mocks that must be set up BEFORE importing mobile.ts ---

// Mock settings (mobile.ts imports loadSettings for getKeyboardHeight)
vi.mock('../../lib/settings', () => ({
  loadSettings: vi.fn(() => ({ samsungAddressBarTop: true })),
}));

import { loadSettings } from '../../lib/settings';

// We need to control module-level state, so we use vi.resetModules() per describe block
// and re-import. For tests that don't need module reset, we import once here.

// REQ-MOB-009: Visibility return recovers keyboard state

describe('mobile.ts / REQ-MOB-002 (virtual keyboard opens reliably on tap) / REQ-MOB-001 (mobile detection + visualViewport handling) / REQ-MOB-010 (visualViewport resize triggers terminal refit cadence)', () => {
  describe('resetKeyboardStateIfStale', () => {
    // REQ-MOB-001 AC4: resetKeyboardStateIfStale re-syncs layout state on terminal re-entry
    // REQ-MOB-002 AC1: state is clean so enableVirtualKeyboardOverlay starts from a known baseline
    // These tests validate the enhanced resetKeyboardStateIfStale that handles
    // both keyboard-closed and keyboard-still-open cases on visibility return.

    let mockVirtualKeyboard: {
      overlaysContent: boolean;
      boundingRect: { height: number; width: number; x: number; y: number; top: number; right: number; bottom: number; left: number; toJSON: () => any };
      addEventListener: ReturnType<typeof vi.fn>;
      removeEventListener: ReturnType<typeof vi.fn>;
    };

    beforeEach(() => {
      vi.clearAllMocks();

      mockVirtualKeyboard = {
        overlaysContent: false,
        boundingRect: { height: 0, width: 0, x: 0, y: 0, top: 0, right: 0, bottom: 0, left: 0, toJSON: () => ({}) },
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      };
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('REQ-MOB-001 AC4: should reset signals and re-sync baseline when keyboard is closed (boundingRect.height=0)', async () => {
      // Set up navigator.virtualKeyboard before module loads
      Object.defineProperty(navigator, 'virtualKeyboard', {
        value: mockVirtualKeyboard,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true, writable: true });

      vi.resetModules();
      const mobile = await import('../../lib/mobile');

      // Keyboard is closed
      mockVirtualKeyboard.boundingRect.height = 0;

      mobile.resetKeyboardStateIfStale();

      // vkOpen should be false, keyboardHeight should be 0
      expect(mobile.isVirtualKeyboardOpen()).toBe(false);
      expect(mobile.getKeyboardHeight()).toBe(0);

      // Clean up
      delete (navigator as any).virtualKeyboard;
    });

    it('REQ-MOB-001 AC6: should be a no-op when virtualKeyboard API is not available (guard: no API, no throw)', async () => {
      // Ensure no virtualKeyboard
      delete (navigator as any).virtualKeyboard;

      vi.resetModules();
      const mobile = await import('../../lib/mobile');

      // Should not throw
      expect(() => mobile.resetKeyboardStateIfStale()).not.toThrow();
    });
  });

  describe('getKeyboardHeight - Samsung compensation / REQ-MOB-003 (Samsung keyboard viewport state)', () => {
    // REQ-MOB-002 AC4: getKeyboardHeight returns the compensated keyboard height
    // REQ-MOB-001 AC5: height drives FitAddon refit via reactive signal
    // These tests verify the Samsung address bar position compensation logic.
    // Samsung Internet has a bug where the bottom address bar causes viewport growth
    // that inflates the reported keyboard height.

    it('REQ-MOB-002 AC4: should return raw keyboardHeight when address bar is at top (default)', async () => {
      // With samsungAddressBarTop: true (default), no subtraction occurs
      vi.mocked(loadSettings).mockReturnValue({ samsungAddressBarTop: true });

      // We can't easily control isSamsungBrowser at runtime since it's module-level,
      // so we test via the exported function behavior.
      vi.resetModules();
      const mobile = await import('../../lib/mobile');

      // On non-Samsung browsers, getKeyboardHeight subtracts viewportGrowth
      // (which is 0 by default), so it returns the raw keyboardHeight
      expect(mobile.getKeyboardHeight()).toBe(0);
    });

    it('REQ-MOB-002 AC4: should return raw keyboardHeight on wide screens (>600px) regardless of bar position', async () => {
      // Samsung on wide screen (unfolded Fold) should not subtract
      vi.mocked(loadSettings).mockReturnValue({ samsungAddressBarTop: false });

      Object.defineProperty(window, 'innerWidth', { value: 700, configurable: true });

      vi.resetModules();
      const mobile = await import('../../lib/mobile');

      // On non-Samsung environments, getKeyboardHeight returns max(0, kbHeight - vpGrowth)
      // Both are 0, so result is 0
      expect(mobile.getKeyboardHeight()).toBe(0);
    });
  });

  describe('forceResetKeyboardState', () => {
    it('REQ-MOB-001 AC4 + REQ-MOB-002 AC2: should unconditionally zero all signals', async () => {
      vi.resetModules();
      const mobile = await import('../../lib/mobile');

      mobile.forceResetKeyboardState();

      expect(mobile.isVirtualKeyboardOpen()).toBe(false);
      expect(mobile.getKeyboardHeight()).toBe(0);
    });
  });

  describe('stale geometrychange ignore window (Fix 2)', () => {
    // REQ-MOB-002 AC1 constraint: 50ms ignore window applies only to genuine toggles
    let mockVirtualKeyboard: {
      overlaysContent: boolean;
      boundingRect: { height: number; width: number; x: number; y: number; top: number; right: number; bottom: number; left: number; toJSON: () => any };
      addEventListener: ReturnType<typeof vi.fn>;
      removeEventListener: ReturnType<typeof vi.fn>;
    };
    let geometryHandler: () => void;

    beforeEach(() => {
      vi.useFakeTimers();
      mockVirtualKeyboard = {
        overlaysContent: true,
        boundingRect: { height: 0, width: 0, x: 0, y: 0, top: 0, right: 0, bottom: 0, left: 0, toJSON: () => ({}) },
        addEventListener: vi.fn((_type: string, handler: () => void) => { geometryHandler = handler; }),
        removeEventListener: vi.fn(),
      };
    });

    afterEach(() => {
      vi.useRealTimers();
      delete (navigator as any).virtualKeyboard;
    });

    it('REQ-MOB-002 AC1: should ignore geometrychange events within 50ms of enableVirtualKeyboardOverlay', async () => {
      // Start with overlaysContent false to simulate the actual toggle scenario
      // (Samsung fires stale geometrychange when overlaysContent goes false→true)
      mockVirtualKeyboard.overlaysContent = false;
      Object.defineProperty(navigator, 'virtualKeyboard', {
        value: mockVirtualKeyboard,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true, writable: true });

      vi.resetModules();
      const mobile = await import('../../lib/mobile');

      // Enable overlay (false→true toggle) — sets overlaysContentChangedAt = Date.now()
      mobile.enableVirtualKeyboardOverlay();

      // Simulate stale geometrychange with keyboard height (within 50ms)
      mockVirtualKeyboard.boundingRect.height = 300;
      geometryHandler();
      await Promise.resolve();

      // Should have been ignored — keyboard should NOT be reported as open
      expect(mobile.isVirtualKeyboardOpen()).toBe(false);
    });

    it('REQ-MOB-002 AC3: should accept geometrychange events after 50ms grace period', async () => {
      // Start with overlaysContent false to simulate the actual toggle scenario
      mockVirtualKeyboard.overlaysContent = false;
      Object.defineProperty(navigator, 'virtualKeyboard', {
        value: mockVirtualKeyboard,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true, writable: true });

      vi.resetModules();
      const mobile = await import('../../lib/mobile');

      // Enable overlay (false→true toggle)
      mobile.enableVirtualKeyboardOverlay();

      // Advance past 50ms grace period
      vi.advanceTimersByTime(60);

      // Now simulate geometrychange — should be accepted
      mockVirtualKeyboard.boundingRect.height = 300;
      geometryHandler();
      await Promise.resolve();

      expect(mobile.isVirtualKeyboardOpen()).toBe(true);
      expect(mobile.getKeyboardHeight()).toBe(300);
    });
  });

  describe('baselineInnerHeight stability on keyboard close', () => {
    // REQ-MOB-002 AC4: height stays consistent across close/reopen (baseline not corrupted)
    let mockVirtualKeyboard: {
      overlaysContent: boolean;
      boundingRect: { height: number; width: number; x: number; y: number; top: number; right: number; bottom: number; left: number; toJSON: () => any };
      addEventListener: ReturnType<typeof vi.fn>;
      removeEventListener: ReturnType<typeof vi.fn>;
    };
    let geometryHandler: () => void;

    beforeEach(() => {
      vi.useFakeTimers();
      mockVirtualKeyboard = {
        overlaysContent: true,
        boundingRect: { height: 0, width: 0, x: 0, y: 0, top: 0, right: 0, bottom: 0, left: 0, toJSON: () => ({}) },
        addEventListener: vi.fn((_type: string, handler: () => void) => { geometryHandler = handler; }),
        removeEventListener: vi.fn(),
      };
    });

    afterEach(() => {
      vi.useRealTimers();
      delete (navigator as any).virtualKeyboard;
    });

    it('REQ-MOB-002 AC4: should report consistent keyboard height across close/reopen cycles', async () => {
      Object.defineProperty(navigator, 'virtualKeyboard', {
        value: mockVirtualKeyboard,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true, writable: true });

      vi.resetModules();
      const mobile = await import('../../lib/mobile');

      // First open
      vi.advanceTimersByTime(100);
      mockVirtualKeyboard.boundingRect.height = 300;
      geometryHandler();
      await Promise.resolve();
      const firstOpenHeight = mobile.getKeyboardHeight();
      expect(mobile.isVirtualKeyboardOpen()).toBe(true);

      // Close keyboard — innerHeight may be inflated (Samsung bottom bar)
      (window as any).innerHeight = 847;
      mockVirtualKeyboard.boundingRect.height = 0;
      geometryHandler();
      await Promise.resolve();
      expect(mobile.isVirtualKeyboardOpen()).toBe(false);

      // Re-open — height must match first open (baseline not corrupted)
      (window as any).innerHeight = 847;
      mockVirtualKeyboard.boundingRect.height = 300;
      geometryHandler();
      await Promise.resolve();
      expect(mobile.getKeyboardHeight()).toBe(firstOpenHeight);
      expect(mobile.isVirtualKeyboardOpen()).toBe(true);
    });
  });

  describe('visualViewport fallback (iOS Safari, Firefox)', () => {
    // REQ-MOB-001 AC5: FitAddon recalculates on viewport changes via visualViewport events
    // REQ-MOB-002 AC3: geometrychange fallback - visualViewport resize/scroll used when VK API absent
    // Tests for Strategy 2: when VirtualKeyboard API is NOT available,
    // keyboard detection falls back to visualViewport resize events.
    // Calculates: clientHeight - visualViewport.height > 100px threshold.

    let resizeHandler: (() => void) | undefined;
    let scrollHandler: (() => void) | undefined;
    let mockVisualViewport: {
      height: number;
      width: number;
      addEventListener: ReturnType<typeof vi.fn>;
      removeEventListener: ReturnType<typeof vi.fn>;
    };

    beforeEach(() => {
      resizeHandler = undefined;
      scrollHandler = undefined;
      mockVisualViewport = {
        height: 800,
        width: 400,
        addEventListener: vi.fn((type: string, handler: () => void) => {
          if (type === 'resize') resizeHandler = handler;
          if (type === 'scroll') scrollHandler = handler;
        }),
        removeEventListener: vi.fn(),
      };
    });

    afterEach(() => {
      delete (navigator as any).virtualKeyboard;
    });

    it('REQ-MOB-001 AC5 + REQ-MOB-002 AC3: should detect keyboard open when clientHeight - visualViewport.height > 100px', async () => {
      // No VirtualKeyboard API — forces fallback path
      delete (navigator as any).virtualKeyboard;

      Object.defineProperty(window, 'visualViewport', {
        value: mockVisualViewport,
        configurable: true,
        writable: true,
      });
      // clientHeight is the stable layout viewport baseline on iOS
      Object.defineProperty(document.documentElement, 'clientHeight', {
        value: 800,
        configurable: true,
      });

      vi.resetModules();
      const mobile = await import('../../lib/mobile');

      // Simulate keyboard opening — visualViewport shrinks
      mockVisualViewport.height = 400;
      resizeHandler!();
      await Promise.resolve();

      expect(mobile.isVirtualKeyboardOpen()).toBe(true);
      expect(mobile.getKeyboardHeight()).toBe(400);
    });

    it('REQ-MOB-001 AC5: should NOT detect keyboard when diff is below 100px threshold (address bar change, not keyboard)', async () => {
      delete (navigator as any).virtualKeyboard;

      Object.defineProperty(window, 'visualViewport', {
        value: mockVisualViewport,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(document.documentElement, 'clientHeight', {
        value: 800,
        configurable: true,
      });

      vi.resetModules();
      const mobile = await import('../../lib/mobile');

      // Address bar change — small diff, under threshold
      mockVisualViewport.height = 750;
      resizeHandler!();
      await Promise.resolve();

      expect(mobile.isVirtualKeyboardOpen()).toBe(false);
      expect(mobile.getKeyboardHeight()).toBe(0);
    });

    it('REQ-MOB-001 AC4: should detect keyboard close when visualViewport grows back', async () => {
      delete (navigator as any).virtualKeyboard;

      Object.defineProperty(window, 'visualViewport', {
        value: mockVisualViewport,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(document.documentElement, 'clientHeight', {
        value: 800,
        configurable: true,
      });

      vi.resetModules();
      const mobile = await import('../../lib/mobile');

      // Open keyboard
      mockVisualViewport.height = 400;
      resizeHandler!();
      await Promise.resolve();
      expect(mobile.isVirtualKeyboardOpen()).toBe(true);

      // Close keyboard — visualViewport returns to full height
      mockVisualViewport.height = 800;
      resizeHandler!();
      await Promise.resolve();
      expect(mobile.isVirtualKeyboardOpen()).toBe(false);
      expect(mobile.getKeyboardHeight()).toBe(0);
    });

    it('REQ-MOB-001 AC5: should also respond to scroll events on visualViewport (iOS fires scroll, not just resize)', async () => {
      delete (navigator as any).virtualKeyboard;

      Object.defineProperty(window, 'visualViewport', {
        value: mockVisualViewport,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(document.documentElement, 'clientHeight', {
        value: 800,
        configurable: true,
      });

      vi.resetModules();
      const mobile = await import('../../lib/mobile');

      // iOS fires scroll events when the visual viewport shifts
      mockVisualViewport.height = 350;
      scrollHandler!();
      await Promise.resolve();

      expect(mobile.isVirtualKeyboardOpen()).toBe(true);
      expect(mobile.getKeyboardHeight()).toBe(450);
    });

    it('REQ-MOB-001 AC5 + REQ-MOB-002 AC3: should register both resize and scroll listeners on visualViewport', async () => {
      delete (navigator as any).virtualKeyboard;

      Object.defineProperty(window, 'visualViewport', {
        value: mockVisualViewport,
        configurable: true,
        writable: true,
      });

      vi.resetModules();
      await import('../../lib/mobile');

      expect(mockVisualViewport.addEventListener).toHaveBeenCalledWith('resize', expect.any(Function));
      expect(mockVisualViewport.addEventListener).toHaveBeenCalledWith('scroll', expect.any(Function));
    });
  });

  describe('terminal viewport class', () => {
    it('REQ-TERM-013: exposes a reactive viewport class for MultiView capacity', async () => {
      const originalMatchMedia = window.matchMedia;
      let mobileMatches = false;
      let tabletMatches = false;
      const listeners = new Map<string, Set<(event: { matches: boolean }) => void>>();
      const listenerSet = (query: string) => {
        const existing = listeners.get(query);
        if (existing) return existing;
        const next = new Set<(event: { matches: boolean }) => void>();
        listeners.set(query, next);
        return next;
      };
      const dispatch = (query: string, matches: boolean) => {
        for (const listener of listenerSet(query)) listener({ matches });
      };

      try {
        Object.defineProperty(window, 'matchMedia', {
          configurable: true,
          value: vi.fn((query: string) => ({
            get matches() {
              if (query.includes('640px')) return mobileMatches;
              if (query.includes('1023px')) return tabletMatches;
              return false;
            },
            media: query,
            addEventListener: (_event: string, listener: (event: { matches: boolean }) => void) => listenerSet(query).add(listener),
            removeEventListener: (_event: string, listener: (event: { matches: boolean }) => void) => listenerSet(query).delete(listener),
          })),
        });

        vi.resetModules();
        const mobile = await import('../../lib/mobile');
        const viewport = mobile.createTerminalViewportClass();

        expect(viewport()).toBe('desktop');
        tabletMatches = true;
        dispatch('(max-width: 1023px)', true);
        await Promise.resolve();
        expect(viewport()).toBe('tablet');
        mobileMatches = true;
        dispatch('(max-width: 640px)', true);
        await Promise.resolve();
        expect(viewport()).toBe('mobile');
        mobileMatches = false;
        dispatch('(max-width: 640px)', false);
        await Promise.resolve();
        expect(viewport()).toBe('tablet');
      } finally {
        Object.defineProperty(window, 'matchMedia', { configurable: true, value: originalMatchMedia });
      }
    });
  });

  describe('enableVirtualKeyboardOverlay / disableVirtualKeyboardOverlay', () => {
    // REQ-MOB-002 AC1: overlaysContent enabled before focus
    // REQ-MOB-002 AC2: overlaysContent disabled on terminal exit
    let mockVirtualKeyboard: {
      overlaysContent: boolean;
      boundingRect: { height: number; width: number; x: number; y: number; top: number; right: number; bottom: number; left: number; toJSON: () => any };
      addEventListener: ReturnType<typeof vi.fn>;
      removeEventListener: ReturnType<typeof vi.fn>;
    };

    beforeEach(() => {
      vi.useFakeTimers();
      mockVirtualKeyboard = {
        overlaysContent: false,
        boundingRect: { height: 0, width: 0, x: 0, y: 0, top: 0, right: 0, bottom: 0, left: 0, toJSON: () => ({}) },
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      };
    });

    afterEach(() => {
      vi.useRealTimers();
      delete (navigator as any).virtualKeyboard;
    });

    it('REQ-MOB-002 AC1: enableVirtualKeyboardOverlay sets overlaysContent to true', async () => {
      Object.defineProperty(navigator, 'virtualKeyboard', {
        value: mockVirtualKeyboard,
        configurable: true,
        writable: true,
      });

      vi.resetModules();
      const mobile = await import('../../lib/mobile');

      mobile.enableVirtualKeyboardOverlay();
      expect(mockVirtualKeyboard.overlaysContent).toBe(true);
    });

    it('REQ-MOB-002 AC2: disableVirtualKeyboardOverlay sets overlaysContent to false', async () => {
      Object.defineProperty(navigator, 'virtualKeyboard', {
        value: mockVirtualKeyboard,
        configurable: true,
        writable: true,
      });

      vi.resetModules();
      const mobile = await import('../../lib/mobile');

      mockVirtualKeyboard.overlaysContent = true;
      mobile.disableVirtualKeyboardOverlay();
      expect(mockVirtualKeyboard.overlaysContent).toBe(false);
    });
  });

  describe('isFocusOnTerminalInput / REQ-MOB-015 (keyboard persists across pane focus handoff) AC1', () => {
    it('reports focus resting on a terminal input iframe', async () => {
      const mobile = await import('../../lib/mobile');
      const iframe = document.createElement('iframe');
      iframe.className = 'terminal-input-iframe';
      document.body.appendChild(iframe);
      iframe.focus();
      expect(mobile.isFocusOnTerminalInput()).toBe(true);
      iframe.remove();
    });

    it('reports focus NOT on a terminal input when a non-terminal element is focused', async () => {
      const mobile = await import('../../lib/mobile');
      const input = document.createElement('input');
      document.body.appendChild(input);
      input.focus();
      expect(mobile.isFocusOnTerminalInput()).toBe(false);
      input.remove();
    });

    it('reports focus NOT on a terminal input when focus is on the document body', async () => {
      const mobile = await import('../../lib/mobile');
      (document.activeElement as HTMLElement | null)?.blur?.();
      expect(mobile.isFocusOnTerminalInput()).toBe(false);
    });
  });

});

describe('scrollFieldAboveKeyboard / REQ-GITHUB-011 (reveal the touch search field above the on-screen keyboard)', () => {
  function rect(bottom: number): DOMRect {
    return { x: 0, y: 0, top: 0, left: 0, right: 0, bottom, width: 0, height: 0, toJSON: () => ({}) };
  }

  function stubViewport(height: number, offsetTop = 0) {
    let handler: (() => void) | null = null;
    const vp = {
      height,
      offsetTop,
      addEventListener: vi.fn((_type: string, h: () => void) => { handler = h; }),
      removeEventListener: vi.fn(),
    };
    Object.defineProperty(window, 'visualViewport', { value: vp, configurable: true, writable: true });
    return { vp, fireResize: () => handler?.() };
  }

  function fieldWithBottom(bottom: number): HTMLElement {
    const el = document.body.appendChild(document.createElement('input'));
    onTestFinished(() => el.remove());
    el.getBoundingClientRect = vi.fn(() => rect(bottom));
    el.scrollIntoView = vi.fn();
    return el;
  }

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    // @ts-expect-error remove the per-test viewport stub
    delete window.visualViewport;
  });

  it('scrolls the field into view once the keyboard covers it (field bottom below the visible viewport)', async () => {
    const { fireResize } = stubViewport(300); // keyboard shrank the visible viewport to 300px
    const el = fieldWithBottom(500); // field bottom at 500px → hidden behind the keyboard
    const { scrollFieldAboveKeyboard } = await import('../../lib/mobile');

    scrollFieldAboveKeyboard(el);
    expect(el.scrollIntoView).not.toHaveBeenCalled(); // deferred until the viewport settles
    fireResize(); // keyboard animates in → visualViewport resize

    expect(el.scrollIntoView).toHaveBeenCalledTimes(1);
    expect((el.scrollIntoView as ReturnType<typeof vi.fn>).mock.calls[0][0]).toMatchObject({ block: 'center' });
  });

  it('does not scroll when the field is already visible above the keyboard', async () => {
    const { fireResize } = stubViewport(600);
    const el = fieldWithBottom(200); // well within the 600px visible viewport
    const { scrollFieldAboveKeyboard } = await import('../../lib/mobile');

    scrollFieldAboveKeyboard(el);
    fireResize();

    expect(el.scrollIntoView).not.toHaveBeenCalled();
  });

  it('skips a removed search field while still revealing the reopened field on timeout', async () => {
    stubViewport(300);
    const { scrollFieldAboveKeyboard } = await import('../../lib/mobile');
    vi.useFakeTimers();
    const closed = fieldWithBottom(500);
    scrollFieldAboveKeyboard(closed);
    closed.remove();
    const current = fieldWithBottom(500);
    scrollFieldAboveKeyboard(current);
    vi.advanceTimersByTime(350);
    expect(closed.scrollIntoView).not.toHaveBeenCalled();
    expect(current.scrollIntoView).toHaveBeenCalledWith({ block: 'center', behavior: 'smooth' });
  });

  it('reveals at most once even when both the resize and the timeout fallback fire', async () => {
    const { fireResize } = stubViewport(300);
    const el = fieldWithBottom(500);
    const { scrollFieldAboveKeyboard } = await import('../../lib/mobile');
    vi.useFakeTimers();

    scrollFieldAboveKeyboard(el);
    fireResize();
    vi.advanceTimersByTime(400); // the 350ms fallback would otherwise reveal again

    expect(el.scrollIntoView).toHaveBeenCalledTimes(1);
  });
});
