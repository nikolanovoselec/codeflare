import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@solidjs/testing-library';
import { createSignal, flush } from 'solid-js';
import TerminalTabs from '../../components/TerminalTabs';
import { sessionStore } from '../../stores/session';

// Mock isMobile - default to desktop (false)
const isMobileMock = vi.hoisted(() => ({ value: false }));
vi.mock('../../lib/mobile', () => ({
  isMobile: () => isMobileMock.value,
}));

// Mock the session store
vi.mock('../../stores/session', () => ({
  sessionStore: {
    getTerminalsForSession: vi.fn(),
    addTerminalTab: vi.fn(),
    setActiveTerminalTab: vi.fn(),
    removeTerminalTab: vi.fn(),
    reorderTerminalTabs: vi.fn(),
    getTabOrder: vi.fn(),
    getTilingForSession: vi.fn(),
    setTilingLayout: vi.fn(),
    sessions: [],
  },
}));

describe('TerminalTabs Component', () => {
  const mockSessionId = 'test-session-123';

  beforeEach(() => {
    vi.clearAllMocks();
    isMobileMock.value = false;
  });

  afterEach(() => {
    cleanup();
  });

  describe('Tab Rendering', () => {
    it('should render tabs for all terminals in session', () => {
      vi.mocked(sessionStore.getTerminalsForSession).mockReturnValue({
        tabs: [
          { id: '1', createdAt: new Date().toISOString() },
          { id: '2', createdAt: new Date().toISOString() },
        ],
        activeTabId: '1',
        tabOrder: ['1', '2'],
        tiling: { enabled: false, layout: 'tabbed' },
      });

      render(() => <TerminalTabs sessionId={mockSessionId} />);

      expect(screen.getByTestId('terminal-tab-1')).toBeInTheDocument();
      expect(screen.getByTestId('terminal-tab-2')).toBeInTheDocument();
    });

    it('should render tab icons with correct test ids', () => {
      vi.mocked(sessionStore.getTerminalsForSession).mockReturnValue({
        tabs: [{ id: '1', createdAt: new Date().toISOString() }],
        activeTabId: '1',
        tabOrder: ['1'],
        tiling: { enabled: false, layout: 'tabbed' },
      });

      render(() => <TerminalTabs sessionId={mockSessionId} />);

      expect(screen.getByTestId('terminal-tab-1-icon')).toBeInTheDocument();
    });

    it('should render add tab button when under max tabs', () => {
      vi.mocked(sessionStore.getTerminalsForSession).mockReturnValue({
        tabs: [{ id: '1', createdAt: new Date().toISOString() }],
        activeTabId: '1',
        tabOrder: ['1'],
        tiling: { enabled: false, layout: 'tabbed' },
      });

      render(() => <TerminalTabs sessionId={mockSessionId} />);

      expect(screen.getByTestId('terminal-tab-add')).toBeInTheDocument();
    });

    it('should not render add tab button when at max tabs', () => {
      vi.mocked(sessionStore.getTerminalsForSession).mockReturnValue({
        tabs: [
          { id: '1', createdAt: new Date().toISOString() },
          { id: '2', createdAt: new Date().toISOString() },
          { id: '3', createdAt: new Date().toISOString() },
          { id: '4', createdAt: new Date().toISOString() },
          { id: '5', createdAt: new Date().toISOString() },
          { id: '6', createdAt: new Date().toISOString() },
        ],
        activeTabId: '1',
        tabOrder: ['1', '2', '3', '4', '5', '6'],
        tiling: { enabled: false, layout: 'tabbed' },
      });

      render(() => <TerminalTabs sessionId={mockSessionId} />);

      expect(screen.queryByTestId('terminal-tab-add')).not.toBeInTheDocument();
    });
  });

  describe('Keyboard tab selection', () => {
    it('REQ-TERM-007 AC1: exposes tab semantics and selects adjacent tabs with arrow keys', () => {
      vi.mocked(sessionStore.getTerminalsForSession).mockReturnValue({
        tabs: [
          { id: '1', createdAt: new Date().toISOString() },
          { id: '2', createdAt: new Date().toISOString() },
        ],
        activeTabId: '1',
        tabOrder: ['1', '2'],
        tiling: { enabled: false, layout: 'tabbed' },
      });

      render(() => <TerminalTabs sessionId={mockSessionId} />);

      expect(screen.getByRole('tablist')).toHaveAttribute('aria-label', 'Terminals');
      const firstTab = screen.getByTestId('terminal-tab-1');
      expect(firstTab).toHaveAttribute('role', 'tab');
      expect(firstTab).toHaveAttribute('aria-selected', 'true');
      expect(firstTab).toHaveAttribute('tabindex', '0');

      fireEvent.keyDown(firstTab, { key: 'ArrowRight' });
      expect(sessionStore.setActiveTerminalTab).toHaveBeenCalledWith(mockSessionId, '2');
    });

    it('REQ-TERM-007 AC1: selects a focused tab with Enter or Space', () => {
      vi.mocked(sessionStore.getTerminalsForSession).mockReturnValue({
        tabs: [
          { id: '1', createdAt: new Date().toISOString() },
          { id: '2', createdAt: new Date().toISOString() },
        ],
        activeTabId: '1',
        tabOrder: ['1', '2'],
        tiling: { enabled: false, layout: 'tabbed' },
      });

      render(() => <TerminalTabs sessionId={mockSessionId} />);
      const secondTab = screen.getByTestId('terminal-tab-2');
      fireEvent.keyDown(secondTab, { key: 'Enter' });
      fireEvent.keyDown(secondTab, { key: ' ' });

      expect(sessionStore.setActiveTerminalTab).toHaveBeenNthCalledWith(1, mockSessionId, '2');
      expect(sessionStore.setActiveTerminalTab).toHaveBeenNthCalledWith(2, mockSessionId, '2');
    });
  });

  describe('Active Tab Styling', () => {
    it('should apply active class to active tab', () => {
      vi.mocked(sessionStore.getTerminalsForSession).mockReturnValue({
        tabs: [
          { id: '1', createdAt: new Date().toISOString() },
          { id: '2', createdAt: new Date().toISOString() },
        ],
        activeTabId: '1',
        tabOrder: ['1', '2'],
        tiling: { enabled: false, layout: 'tabbed' },
      });

      render(() => <TerminalTabs sessionId={mockSessionId} />);

      const activeTab = screen.getByTestId('terminal-tab-1');
      const inactiveTab = screen.getByTestId('terminal-tab-2');

      expect(activeTab).toHaveClass('terminal-tab--active');
      expect(inactiveTab).not.toHaveClass('terminal-tab--active');
    });
  });

  describe('Close Button', () => {
    it('should render close button only for tabs 2+ when multiple tabs exist', () => {
      vi.mocked(sessionStore.getTerminalsForSession).mockReturnValue({
        tabs: [
          { id: '1', createdAt: new Date().toISOString() },
          { id: '2', createdAt: new Date().toISOString() },
        ],
        activeTabId: '1',
        tabOrder: ['1', '2'],
        tiling: { enabled: false, layout: 'tabbed' },
      });

      render(() => <TerminalTabs sessionId={mockSessionId} />);

      expect(screen.queryByTestId('terminal-tab-1-close')).not.toBeInTheDocument();
      expect(screen.getByTestId('terminal-tab-2-close')).toBeInTheDocument();
    });

    it('should not render close button when only one tab exists', () => {
      vi.mocked(sessionStore.getTerminalsForSession).mockReturnValue({
        tabs: [{ id: '1', createdAt: new Date().toISOString() }],
        activeTabId: '1',
        tabOrder: ['1'],
        tiling: { enabled: false, layout: 'tabbed' },
      });

      render(() => <TerminalTabs sessionId={mockSessionId} />);

      expect(screen.queryByTestId('terminal-tab-1-close')).not.toBeInTheDocument();
    });
  });

  describe('Click Handlers', () => {
    it('should call setActiveTerminalTab when tab is clicked', () => {
      vi.mocked(sessionStore.getTerminalsForSession).mockReturnValue({
        tabs: [
          { id: '1', createdAt: new Date().toISOString() },
          { id: '2', createdAt: new Date().toISOString() },
        ],
        activeTabId: '1',
        tabOrder: ['1', '2'],
        tiling: { enabled: false, layout: 'tabbed' },
      });

      render(() => <TerminalTabs sessionId={mockSessionId} />);

      const tab2 = screen.getByTestId('terminal-tab-2');
      fireEvent.click(tab2);

      expect(sessionStore.setActiveTerminalTab).toHaveBeenCalledWith(mockSessionId, '2');
    });

    it('should call addTerminalTab when add button is clicked', () => {
      vi.mocked(sessionStore.getTerminalsForSession).mockReturnValue({
        tabs: [{ id: '1', createdAt: new Date().toISOString() }],
        activeTabId: '1',
        tabOrder: ['1'],
        tiling: { enabled: false, layout: 'tabbed' },
      });

      render(() => <TerminalTabs sessionId={mockSessionId} />);

      const addButton = screen.getByTestId('terminal-tab-add');
      fireEvent.click(addButton);

      expect(sessionStore.addTerminalTab).toHaveBeenCalledWith(mockSessionId);
    });

    it('should call removeTerminalTab when close button is clicked', () => {
      vi.mocked(sessionStore.getTerminalsForSession).mockReturnValue({
        tabs: [
          { id: '1', createdAt: new Date().toISOString() },
          { id: '2', createdAt: new Date().toISOString() },
        ],
        activeTabId: '1',
        tabOrder: ['1', '2'],
        tiling: { enabled: false, layout: 'tabbed' },
      });

      render(() => <TerminalTabs sessionId={mockSessionId} />);

      const closeButton = screen.getByTestId('terminal-tab-2-close');
      fireEvent.click(closeButton);

      expect(sessionStore.removeTerminalTab).toHaveBeenCalledWith(mockSessionId, '2');
    });

    it('should not trigger tab selection when close button is clicked', () => {
      vi.mocked(sessionStore.getTerminalsForSession).mockReturnValue({
        tabs: [
          { id: '1', createdAt: new Date().toISOString() },
          { id: '2', createdAt: new Date().toISOString() },
        ],
        activeTabId: '1',
        tabOrder: ['1', '2'],
        tiling: { enabled: false, layout: 'tabbed' },
      });

      render(() => <TerminalTabs sessionId={mockSessionId} />);

      const closeButton = screen.getByTestId('terminal-tab-2-close');
      fireEvent.click(closeButton);

      // setActiveTerminalTab should not be called when clicking close
      expect(sessionStore.setActiveTerminalTab).not.toHaveBeenCalled();
    });
  });

  describe('Tab Labels', () => {
    it('should display correct tab names from config', () => {
      vi.mocked(sessionStore.getTerminalsForSession).mockReturnValue({
        tabs: [
          { id: '1', createdAt: new Date().toISOString() },
          { id: '2', createdAt: new Date().toISOString() },
          { id: '3', createdAt: new Date().toISOString() },
        ],
        activeTabId: '1',
        tabOrder: ['1', '2', '3'],
        tiling: { enabled: false, layout: 'tabbed' },
      });

      render(() => <TerminalTabs sessionId={mockSessionId} />);

      expect(screen.getByText('Terminal 1')).toBeInTheDocument();
      expect(screen.getByText('Terminal 2')).toBeInTheDocument();
      expect(screen.getByText('Terminal 3')).toBeInTheDocument();
    });
  });

  describe('Visual Styling', () => {
    it('tabs have correct data-type attribute', () => {
      vi.mocked(sessionStore.getTerminalsForSession).mockReturnValue({
        tabs: [
          { id: '1', createdAt: new Date().toISOString() },
          { id: '2', createdAt: new Date().toISOString() },
          { id: '3', createdAt: new Date().toISOString() },
          { id: '4', createdAt: new Date().toISOString() },
        ],
        activeTabId: '1',
        tabOrder: ['1', '2', '3', '4'],
        tiling: { enabled: false, layout: 'tabbed' },
      });

      render(() => <TerminalTabs sessionId={mockSessionId} />);

      // All tabs show generic defaults (process detection overrides at runtime)
      expect(screen.getByTestId('terminal-tab-1')).toHaveAttribute('data-type', 'Terminal 1');
      expect(screen.getByTestId('terminal-tab-2')).toHaveAttribute('data-type', 'Terminal 2');
      expect(screen.getByTestId('terminal-tab-3')).toHaveAttribute('data-type', 'Terminal 3');
      expect(screen.getByTestId('terminal-tab-4')).toHaveAttribute('data-type', 'Terminal 4');
    });

    it('active tab has gradient background class', () => {
      vi.mocked(sessionStore.getTerminalsForSession).mockReturnValue({
        tabs: [
          { id: '1', createdAt: new Date().toISOString() },
          { id: '2', createdAt: new Date().toISOString() },
        ],
        activeTabId: '1',
        tabOrder: ['1', '2'],
        tiling: { enabled: false, layout: 'tabbed' },
      });

      render(() => <TerminalTabs sessionId={mockSessionId} />);

      const activeTab = screen.getByTestId('terminal-tab-1');
      const inactiveTab = screen.getByTestId('terminal-tab-2');

      // Active tab should have the active class which includes gradient background styles
      expect(activeTab).toHaveClass('terminal-tab--active');
      expect(inactiveTab).not.toHaveClass('terminal-tab--active');
    });
  });

  describe('Drag and Drop Reordering', () => {
    it('should not render drag handle for tab 1 (fixed position)', () => {
      vi.mocked(sessionStore.getTerminalsForSession).mockReturnValue({
        tabs: [
          { id: '1', createdAt: new Date().toISOString() },
          { id: '2', createdAt: new Date().toISOString() },
        ],
        activeTabId: '1',
        tabOrder: ['1', '2'],
        tiling: { enabled: false, layout: 'tabbed' },
      });

      render(() => <TerminalTabs sessionId={mockSessionId} />);

      // Tab 1 should not have a drag handle
      expect(screen.queryByTestId('terminal-tab-1-drag-handle')).not.toBeInTheDocument();
    });

    it('should render drag handle for tabs 2+ on hover', () => {
      vi.mocked(sessionStore.getTerminalsForSession).mockReturnValue({
        tabs: [
          { id: '1', createdAt: new Date().toISOString() },
          { id: '2', createdAt: new Date().toISOString() },
          { id: '3', createdAt: new Date().toISOString() },
        ],
        activeTabId: '1',
        tabOrder: ['1', '2', '3'],
        tiling: { enabled: false, layout: 'tabbed' },
      });

      render(() => <TerminalTabs sessionId={mockSessionId} />);

      // Tabs 2 and 3 should have drag handles (visible on hover via CSS)
      expect(screen.getByTestId('terminal-tab-2-drag-handle')).toBeInTheDocument();
      expect(screen.getByTestId('terminal-tab-3-drag-handle')).toBeInTheDocument();
    });

    it('should render tabs in tabOrder sequence', () => {
      vi.mocked(sessionStore.getTerminalsForSession).mockReturnValue({
        tabs: [
          { id: '1', createdAt: new Date().toISOString() },
          { id: '2', createdAt: new Date().toISOString() },
          { id: '3', createdAt: new Date().toISOString() },
        ],
        activeTabId: '1',
        tabOrder: ['1', '3', '2'], // Custom order: tab 3 before tab 2
        tiling: { enabled: false, layout: 'tabbed' },
      });

      render(() => <TerminalTabs sessionId={mockSessionId} />);

      // Get all tabs
      const tabs = screen.getAllByTestId(/^terminal-tab-\d$/);
      expect(tabs).toHaveLength(3);

      // Verify order matches tabOrder: 1, 3, 2
      expect(tabs[0]).toHaveAttribute('data-testid', 'terminal-tab-1');
      expect(tabs[1]).toHaveAttribute('data-testid', 'terminal-tab-3');
      expect(tabs[2]).toHaveAttribute('data-testid', 'terminal-tab-2');
    });

    function renderStrip() {
      const [inert, setInert] = createSignal(false);
      const [session, setSession] = createSignal(mockSessionId);
      vi.mocked(sessionStore.getTerminalsForSession).mockReturnValue({
        tabs: ['1', '2', '3', '4'].map(id => ({ id, createdAt: '' })),
        activeTabId: '1',
        tabOrder: ['1', '3', '2', '4'],
        tiling: { enabled: false, layout: 'tabbed' },
      });
      const { unmount } = render(() => <TerminalTabs sessionId={session()} inert={inert()} />);
      flush();
      screen.getAllByRole('tab').forEach((tab, index) => {
        vi.spyOn(tab, 'getBoundingClientRect').mockReturnValue(new DOMRect(index * 100, 0, 100, 30));
      });
      return { handle: screen.getByTestId('terminal-tab-3-drag-handle'), setInert, setSession, unmount };
    }

    // jsdom only recognizes pointer 1 as active for pointer capture.
    const start = { pointerId: 1, isPrimary: true, button: 0, clientX: 115, clientY: 15 };
    const end = { ...start, clientX: 350 };

    it('moves a handle across the saved order without selecting the dragged tab', () => {
      const { handle } = renderStrip();
      fireEvent.pointerDown(handle, start);
      fireEvent.pointerMove(handle, end);
      flush();
      expect(screen.getByTestId('terminal-tab-3')).toHaveClass('terminal-tab--dragging');
      fireEvent.pointerUp(handle, { ...end, pointerId: 8 });
      expect(sessionStore.reorderTerminalTabs).not.toHaveBeenCalled();
      fireEvent.pointerUp(handle, end);
      fireEvent.click(handle);
      expect(sessionStore.reorderTerminalTabs).toHaveBeenCalledExactlyOnceWith(mockSessionId, ['1', '2', '4', '3']);
      expect(sessionStore.setActiveTerminalTab).not.toHaveBeenCalled();
      fireEvent.pointerDown(handle, start);
      fireEvent.pointerMove(handle, { ...start, clientX: 117 });
      fireEvent.pointerUp(handle, start);
      fireEvent.click(handle);
      expect(sessionStore.setActiveTerminalTab).toHaveBeenCalledWith(mockSessionId, '3');
    });

    it('ignores tab bodies, secondary presses, fixed and outside drops', () => {
      const { handle } = renderStrip();
      for (const [source, down, up] of [
        [screen.getByTestId('terminal-tab-3'), start, end],
        [handle, { ...start, button: 2 }, end],
        [handle, { ...start, isPrimary: false }, end],
        [handle, start, { ...end, clientX: 50 }],
        [handle, start, { ...end, clientY: 200 }],
      ] as const) {
        fireEvent.pointerDown(source, down);
        fireEvent.pointerMove(source, up);
        fireEvent.pointerUp(source, up);
      }
      expect(sessionStore.reorderTerminalTabs).not.toHaveBeenCalled();
    });

    it.each(['cancel', 'escape', 'blur', 'capture loss', 'inert', 'session', 'unmount'])('abandons a drag on %s', reason => {
      const { handle, setInert, setSession, unmount } = renderStrip();
      fireEvent.pointerDown(handle, start);
      fireEvent.pointerMove(handle, end);
      flush();
      expect(screen.getByTestId('terminal-tab-3')).toHaveClass('terminal-tab--dragging');
      if (reason === 'cancel') fireEvent.pointerCancel(handle, end);
      if (reason === 'escape') fireEvent.keyDown(document, { key: 'Escape' });
      if (reason === 'blur') window.dispatchEvent(new Event('blur'));
      if (reason === 'capture loss') fireEvent.lostPointerCapture(handle, end);
      if (reason === 'inert') setInert(true);
      if (reason === 'session') setSession('other');
      if (reason === 'unmount') unmount();
      flush();
      if (reason !== 'unmount') expect(screen.getByTestId('terminal-tab-3')).not.toHaveClass('terminal-tab--dragging');
      if (reason === 'inert') expect(screen.getByTestId('terminal-tabs')).toHaveAttribute('inert');
      fireEvent.pointerUp(document, end);
      expect(sessionStore.reorderTerminalTabs).not.toHaveBeenCalled();
    });

    it('sorts by touch at tablet width with a visible drag handle', () => {
      vi.useFakeTimers();
      try {
        vi.stubGlobal('innerWidth', 820);
        renderStrip();
        const handle = screen.getByTestId('terminal-tab-4-drag-handle');
        fireEvent.pointerDown(handle, { ...end, pointerType: 'touch' });
        vi.advanceTimersByTime(550);
        flush();
        expect(screen.queryByTestId('close-popup-4')).not.toBeInTheDocument();
        fireEvent.pointerMove(handle, { ...start, pointerType: 'touch' });
        fireEvent.pointerUp(handle, { ...start, pointerType: 'touch' });
        expect(sessionStore.reorderTerminalTabs).toHaveBeenCalledWith(mockSessionId, ['1', '4', '3', '2']);
      } finally {
        vi.unstubAllGlobals();
        vi.useRealTimers();
      }
    });
  });

  describe('Tiling-aware tab selection', () => {
    it('disables tiling when clicking a tab not visible in tiled layout', () => {
      vi.mocked(sessionStore.getTerminalsForSession).mockReturnValue({
        tabs: [
          { id: '1', createdAt: '' }, { id: '2', createdAt: '' },
          { id: '3', createdAt: '' }, { id: '4', createdAt: '' },
          { id: '5', createdAt: '' }, { id: '6', createdAt: '' },
        ],
        activeTabId: '1',
        tabOrder: ['1', '2', '3', '4', '5', '6'],
        tiling: { enabled: true, layout: '3-split' },
      });
      vi.mocked(sessionStore.getTilingForSession).mockReturnValue({
        enabled: true, layout: '3-split',
      });

      render(() => <TerminalTabs sessionId={mockSessionId} />);
      fireEvent.click(screen.getByTestId('terminal-tab-5'));

      expect(sessionStore.setTilingLayout).toHaveBeenCalledWith(mockSessionId, 'tabbed');
      expect(sessionStore.setActiveTerminalTab).toHaveBeenCalledWith(mockSessionId, '5');
    });

    it('does NOT disable tiling when clicking a tab visible in tiled layout', () => {
      vi.mocked(sessionStore.getTerminalsForSession).mockReturnValue({
        tabs: [
          { id: '1', createdAt: '' }, { id: '2', createdAt: '' },
          { id: '3', createdAt: '' }, { id: '4', createdAt: '' },
        ],
        activeTabId: '1',
        tabOrder: ['1', '2', '3', '4'],
        tiling: { enabled: true, layout: '3-split' },
      });
      vi.mocked(sessionStore.getTilingForSession).mockReturnValue({
        enabled: true, layout: '3-split',
      });

      render(() => <TerminalTabs sessionId={mockSessionId} />);
      fireEvent.click(screen.getByTestId('terminal-tab-2'));

      expect(sessionStore.setTilingLayout).not.toHaveBeenCalled();
      expect(sessionStore.setActiveTerminalTab).toHaveBeenCalledWith(mockSessionId, '2');
    });

    it('does NOT disable tiling when tiling is not enabled', () => {
      vi.mocked(sessionStore.getTerminalsForSession).mockReturnValue({
        tabs: [{ id: '1', createdAt: '' }, { id: '2', createdAt: '' }],
        activeTabId: '1',
        tabOrder: ['1', '2'],
        tiling: { enabled: false, layout: 'tabbed' },
      });
      vi.mocked(sessionStore.getTilingForSession).mockReturnValue(null);

      render(() => <TerminalTabs sessionId={mockSessionId} />);
      fireEvent.click(screen.getByTestId('terminal-tab-2'));

      expect(sessionStore.setTilingLayout).not.toHaveBeenCalled();
    });
  });

  describe('Mobile close popup', () => {
    beforeEach(() => {
      isMobileMock.value = true;
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('shows close popup when tapping already-active tab on mobile', () => {
      vi.mocked(sessionStore.getTerminalsForSession).mockReturnValue({
        tabs: [
          { id: '1', createdAt: '' },
          { id: '2', createdAt: '' },
        ],
        activeTabId: '2',
        tabOrder: ['1', '2'],
        tiling: { enabled: false, layout: 'tabbed' },
      });

      render(() => <TerminalTabs sessionId={mockSessionId} />);

      // Tap the already-active tab 2
      fireEvent.click(screen.getByTestId('terminal-tab-2'));
      flush();

      // Close popup should appear
      expect(screen.getByTestId('close-popup-2')).toBeInTheDocument();
      // Should NOT switch tabs
      expect(sessionStore.setActiveTerminalTab).not.toHaveBeenCalled();
    });

    it('close popup button calls removeTerminalTab', () => {
      vi.mocked(sessionStore.getTerminalsForSession).mockReturnValue({
        tabs: [
          { id: '1', createdAt: '' },
          { id: '2', createdAt: '' },
        ],
        activeTabId: '2',
        tabOrder: ['1', '2'],
        tiling: { enabled: false, layout: 'tabbed' },
      });

      render(() => <TerminalTabs sessionId={mockSessionId} />);

      // Tap active tab to show popup
      fireEvent.click(screen.getByTestId('terminal-tab-2'));
      flush();

      // Click the close button in the popup
      const closeBtn = screen.getByTestId('close-popup-btn-2');
      fireEvent.click(closeBtn);

      expect(sessionStore.removeTerminalTab).toHaveBeenCalledWith(mockSessionId, '2');
    });

    it('does NOT show close popup for tab 1 on mobile', () => {
      vi.mocked(sessionStore.getTerminalsForSession).mockReturnValue({
        tabs: [
          { id: '1', createdAt: '' },
          { id: '2', createdAt: '' },
        ],
        activeTabId: '1',
        tabOrder: ['1', '2'],
        tiling: { enabled: false, layout: 'tabbed' },
      });

      render(() => <TerminalTabs sessionId={mockSessionId} />);

      // Tap active tab 1
      fireEvent.click(screen.getByTestId('terminal-tab-1'));

      // No close popup should appear for tab 1
      expect(screen.queryByTestId('close-popup-1')).not.toBeInTheDocument();
    });

    it('keeps the phone close popup open through long-press release without selecting or sorting', () => {
      vi.mocked(sessionStore.getTerminalsForSession).mockReturnValue({
        tabs: [
          { id: '1', createdAt: '' },
          { id: '2', createdAt: '' },
          { id: '3', createdAt: '' },
        ],
        activeTabId: '1',
        tabOrder: ['1', '2', '3'],
        tiling: { enabled: false, layout: 'tabbed' },
      });

      render(() => <TerminalTabs sessionId={mockSessionId} />);

      // Tab 3 is NOT active — long-press it
      const tab3 = screen.getByTestId('terminal-tab-3');
      fireEvent.pointerDown(tab3, { pointerType: 'touch' });

      // Advance 500ms for long-press threshold
      vi.advanceTimersByTime(500);
      flush();

      expect(screen.getByTestId('close-popup-3')).toBeInTheDocument();
      vi.advanceTimersToNextFrame();
      fireEvent.pointerUp(tab3, { pointerType: 'touch' });
      fireEvent.click(tab3); // Browser compatibility click after touch release.
      expect(screen.getByTestId('close-popup-3')).toBeInTheDocument();
      expect(sessionStore.setActiveTerminalTab).not.toHaveBeenCalled();
      expect(sessionStore.reorderTerminalTabs).not.toHaveBeenCalled();
      fireEvent.click(document.body);
      expect(screen.queryByTestId('close-popup-3')).toBeNull();
    });

    it('long-press on tab 1 does NOT show close popup', () => {
      vi.mocked(sessionStore.getTerminalsForSession).mockReturnValue({
        tabs: [
          { id: '1', createdAt: '' },
          { id: '2', createdAt: '' },
        ],
        activeTabId: '1',
        tabOrder: ['1', '2'],
        tiling: { enabled: false, layout: 'tabbed' },
      });

      render(() => <TerminalTabs sessionId={mockSessionId} />);

      const tab1 = screen.getByTestId('terminal-tab-1');
      fireEvent.pointerDown(tab1);
      vi.advanceTimersByTime(500);
      flush();

      expect(screen.queryByTestId('close-popup-1')).not.toBeInTheDocument();
    });

    it('close popup dismisses when clicking elsewhere', () => {
      vi.mocked(sessionStore.getTerminalsForSession).mockReturnValue({
        tabs: [
          { id: '1', createdAt: '' },
          { id: '2', createdAt: '' },
        ],
        activeTabId: '2',
        tabOrder: ['1', '2'],
        tiling: { enabled: false, layout: 'tabbed' },
      });

      render(() => <TerminalTabs sessionId={mockSessionId} />);

      // Tap active tab to show popup
      fireEvent.click(screen.getByTestId('terminal-tab-2'));
      flush();
      expect(screen.getByTestId('close-popup-2')).toBeInTheDocument();

      // Flush requestAnimationFrame to register the click-outside listener
      vi.advanceTimersToNextFrame();

      // Click elsewhere on the document
      fireEvent.click(document.body);
      flush();

      // Popup should be dismissed
      expect(screen.queryByTestId('close-popup-2')).not.toBeInTheDocument();
    });
  });
});
