import { cleanup, fireEvent, render, screen, waitFor, within } from '@solidjs/testing-library';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSignal } from 'solid-js';
import OperatorActivityButton from '../../components/OperatorActivityButton';
import { piLoginRecoveryCopy, type OperatorActivityDetail } from '../../api/operator-activities';
import { sessionStore } from '../../stores/session';

const getPreferencesMock = vi.hoisted(() => vi.fn());
vi.mock('../../api/client', async original => ({
  ...await original<typeof import('../../api/client')>(),
  getPreferences: getPreferencesMock,
}));

const { listMock, cancelMock, detailMock, readMock } = vi.hoisted(() => ({
  listMock: vi.fn(), cancelMock: vi.fn(), detailMock: vi.fn(), readMock: vi.fn(async (_through: number) => ({ unreadCount: 0 })) }));
vi.mock('../../api/operator-activities', async original => ({
  ...await original<typeof import('../../api/operator-activities')>(),
  listOperatorActivities: async (...args: unknown[]) => {
    const value = await listMock(...args);
    return value && { ...value, workingCount: value.workingCount ?? value.items.filter(
      (item: { executionStatus: string }) => ['queued', 'running', 'waiting', 'cancel-requested', 'unknown'].includes(item.executionStatus)).length,
    unreadCount: value.unreadCount ?? 0,
    latestSequence: value.latestSequence ?? value.items.length };
  },
  cancelOperatorActivity: (...args: unknown[]) => cancelMock(...args),
  getOperatorActivity: (...args: unknown[]) => detailMock(...args),
  acknowledgeOperatorActivities: (through: number) => readMock(through),
}));
afterEach(() => { cleanup(); vi.useRealTimers(); vi.clearAllMocks(); detailMock.mockReset(); });

const active = { activityId: 'activity-1', operatorId: 'reviewer', executionStatus: 'running' as const,
  cleanupStatus: 'pending' as const, collectionStatus: 'unavailable' as const,
  attention: false, sessionId: 'session-1', source: 'Repository dispatch', updatedAt: new Date().toISOString() };

describe('REQ-OPERATOR-083/084/108: direct run diagnostics', () => {
  it('opens the selected run in one action and pages, exports and reopens via passive v2 only', async () => {
    const run = { ...active, activityId: 'chosen-run', operatorId: 'dispatcher', sessionId: null };
    listMock.mockResolvedValue({ items: [active, run] });
    // Ordinary detail can resume cold work. Model that consequence even if the UI
    // discards the response, and keep the real v2 client and schema validation.
    const effects: string[] = [];
    detailMock.mockImplementation(async id => { effects.push(`resume ${id}`); return null; });
    cancelMock.mockImplementation(async id => { effects.push(`cancel ${id}`); });
    const base = `/api/operator-activities/${run.activityId}/diagnostics/v2`;
    const common = { version: 2, activityId: run.activityId, capturedAt: 1000, consistency: 'stable-binding',
      binding: { generation: 1, artifactDigest: 'a'.repeat(64), inputDigest: 'b'.repeat(64) },
      highWater: { events: 3, operations: 0 }, health: { status: 'available', sdkImport: 'host-persisted', gaps: [] },
      retention: { epoch: 0, firstSequence: 1, lastSequence: 3, routineLimit: 1536, failureLimit: 64, terminalLimit: 64,
        evictedRoutine: 0, droppedFailure: 0, droppedTerminal: 0, oversized: 0, rejected: 0 } };
    const correlation = { logicalOrdinal: 3, hostAttemptIndex: 1, submissionDigest: 'c'.repeat(64),
      rootDigest: 'd'.repeat(64), deliveryDigest: 'e'.repeat(64) };
    const events = [['delivery', 'accepted', 'none'], ['tool', 'failed', 'tool-json-invalid'], ['effect', 'unknown', 'effect-unknown']]
      .map(([boundary, outcome, code], i) => ({ kind: 'event', id: `e-${i + 1}`, sequence: i + 1, generation: 1,
        timestamp: i + 1, boundary, outcome, code, correlation, owner: 'host', evidence: 'observed', origin: 'state-transition',
        source: { package: 'codeflare', boundary, baseVersion: null, patchSetDigest: null, status: 'unavailable', frames: [] } }));
    const summary = { ...common, capture: 'enabled', capabilities: [],
      rawCapture: { status: 'unacknowledged', verified: 2, pending: 0, missing: null, unacknowledged: 1 },
      provenance: { hostRevision: null, sdkBaseRuntime: '3.0.0-beta.4', sdkBaseAgents: null, patchSetDigest: null },
      sdkBinding: { status: 'available', rootDigest: correlation.rootDigest, submissionDigest: correlation.submissionDigest },
      fence: { generation: 1, timestamp: 4, boundary: 'settlement', code: 'settlement-failed', uncertain: true },
      diagnosis: { state: 'observed-failure', executionStatus: 'unknown', code: 'settlement-failed',
        settlement: 'model_error', lastConfirmedId: 'e-1', failedId: 'e-3', nextCheck: 'inspect-failure', unresolvedEffects: [{ id: 'e-3', correlation }],
        firstFailure: { id: 'e-2', generation: 1, boundary: 'tool', code: 'tool-json-invalid', correlation: { ...correlation, taskId: 7 },
          previousSuccess: { id: 'e-1', boundary: 'delivery' }, disposition: 'continued' },
        platform: { status: 'matched', eventId: 'e-2', actor: 'OperatorActivity', outcome: 'exceededMemory' } } };
    const page = { ...common, records: events, sourceOrder: 'diagnostic-sequence-then-operation-storage-key',
      retainedStatus: 'complete', pageStatus: 'complete', nextCursor: null };
    let access: 'idle' | 'allowed' | 'denied' = 'idle';
    const responses = new Map<string, unknown>([
      [base, summary], [`${base}/history`, { ...page, records: events.slice(0, 2), nextCursor: 'next', pageStatus: 'more' }],
      [`${base}/history?cursor=next`, { ...page, records: events.slice(2) }],
      [`${base}/export`, { ...page, snapshotDigest: '1'.repeat(64), partDigest: '2'.repeat(64) }],
    ]);
    const downloads: string[] = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      downloads.push(this.download);
    });
    vi.stubGlobal('URL', class extends URL {
      static createObjectURL() { return 'blob:diagnostics'; }
      static revokeObjectURL() {}
    });
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      const url = new URL(input, window.location.origin);
      const path = url.pathname + url.search;
      if (access === 'idle' || !responses.has(path) || init?.method !== 'GET' || init.cache !== 'no-store'
        || init.credentials !== 'same-origin' || init.body !== undefined) effects.push(`unexpected request ${path}`);
      if (access !== 'allowed') return Response.json({ error: 'PRIVATE_ACCESS_DENIED' }, { status: 404 });
      return Response.json(responses.get(path), { headers: { 'cache-control': 'no-store' } });
    });
    const action = async () => {
      const view = await screen.findByRole('button', { name: `View ${run.activityId}` });
      const button = within(view.closest('article')!).getByRole('button', { name: /diagnostic/i });
      button.focus();
      expect(button).toHaveFocus();
      expect(button.tabIndex).toBeGreaterThanOrEqual(0);
      await fireEvent.click(button);
      return within(await screen.findByRole('region', { name: /activity diagnostics/i }));
    };
    try {
      render(() => <OperatorActivityButton enabled />);
      await fireEvent.click(screen.getByRole('button', { name: /operator activity/i }));
      await screen.findByRole('button', { name: `View ${run.activityId}` });
      access = 'allowed';
      const panel = await action();
      // All of this must be understandable without expanding the technical timeline.
      expect(await panel.findByText(/OperatorActivity/)).toBeVisible();
      const visibleFact = (pattern: RegExp) => panel.getAllByText(pattern).find(node => !node.closest('details:not([open])'))!;
      for (const fact of [/memory/i, /delivery/i, /Pi task 7/i, /JSON handoff/i, /settlement/i, /unacknowledged/i, /uncertain|unresolved/i, /do not replay/i]) {
        expect(visibleFact(fact)).toBeVisible();
      }
      expect(await panel.findByText(/view record e-1/i)).not.toBeVisible();
      await fireEvent.click(panel.getByText(/timeline technical details and retained records/i));
      await fireEvent.click(await panel.findByRole('button', { name: /next history page/i }));
      expect(await panel.findByRole('button', { name: /view record e-3/i })).toBeVisible();
      await fireEvent.click(panel.getByRole('button', { name: /export metadata/i }));
      expect(await panel.findByRole('link', { name: /save metadata/i })).toBeVisible();
      expect(downloads).toEqual(['chosen-run-diagnostics.json']);
      await fireEvent.click(screen.getByRole('button', { name: /back to activities/i }));
      access = 'denied';
      const denied = await action();
      expect(await denied.findByRole('alert')).toHaveTextContent(/access|permission|not available/i);
      expect(denied.queryByText(/OperatorActivity|PRIVATE_ACCESS_DENIED/)).toBeNull();
      expect(denied.queryByRole('link', { name: /save metadata/i })).toBeNull();
      expect(effects).toEqual([]);
    } finally {
      cleanup(); click.mockRestore(); vi.unstubAllGlobals(); cancelMock.mockReset();
    }
  });
});

describe('REQ-OPERATOR-086: regional run timestamps', () => {
  it.each([
    { locale: 'de-CH', timeZone: 'Europe/Zurich', instant: '2026-11-10T13:05:06.000Z' },
    { locale: 'de-CH', timeZone: 'Europe/Zurich', instant: '2026-11-10T23:05:06.000Z' },
    { locale: 'en-US', timeZone: 'America/New_York', instant: '2026-11-10T13:05:06.000Z' },
    { locale: 'en-US-u-hc-h23', timeZone: 'America/New_York', instant: '2026-11-10T13:05:06.000Z' },
    { locale: 'de-CH', timeZone: undefined, instant: '2026-11-10T13:05:06.000Z' },
  ])('uses preferred $locale timestamps in $timeZone for overview, detail and refresh ($instant)', async ({ locale, timeZone, instant }) => {
    const previousPreferences = { ...sessionStore.preferences };
    getPreferencesMock.mockResolvedValue({ userTimezone: timeZone });
    const language = vi.spyOn(navigator, 'languages', 'get').mockReturnValue([locale]);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse(instant));
    try {
      await sessionStore.loadPreferences();
      const item = { ...active, updatedAt: instant };
      listMock.mockResolvedValue({ items: [item] });
      detailMock.mockResolvedValue({ ...item, checkpoint: null, result: null });
      render(() => <OperatorActivityButton enabled />);
      await fireEvent.click(screen.getByRole('button', { name: /operator activity/i }));
      // The intentional user-copy contract is native Intl for the preferred region and saved zone.
      const date = new Date(instant);
      const timestamp = date.toLocaleString(locale, { timeZone });
      const refreshTime = date.toLocaleTimeString(locale, { timeZone });
      expect(await screen.findByText(`Updated ${timestamp}`)).toBeVisible();
      expect(await screen.findByText(`Updated ${refreshTime}`)).toBeVisible();
      await fireEvent.click(screen.getByRole('button', { name: 'View activity-1' }));
      expect(await screen.findByText(`Updated ${timestamp}`)).toBeVisible();
      expect(screen.getByText('Execution: running')).toBeVisible();
    } finally {
      // Preserve explicit absence: JSON serialization would omit it and merge the prior zone.
      getPreferencesMock.mockResolvedValue({ ...previousPreferences, userTimezone: previousPreferences.userTimezone });
      await sessionStore.loadPreferences();
      language.mockRestore();
      clock.mockRestore();
    }
  });
});

// REQ-OPERATOR-105: Dispatcher inference context.
describe('REQ-OPERATOR-027: operator activity header control', () => {
  it('opens the existing activity dialog from a labeled Profile action', async () => {
    listMock.mockResolvedValue({ items: [] });
    render(() => <OperatorActivityButton enabled inProfile />);
    const action = screen.getByRole('button', { name: 'Operator activity' });
    expect(action).toHaveTextContent('Operators');
    await fireEvent.click(action);
    const dialog = await screen.findByRole('dialog', { name: 'Operator activity' });
    await fireEvent.click(within(dialog).getByRole('button', { name: 'Close operators' }));
    expect(screen.queryByRole('dialog', { name: 'Operator activity' })).not.toBeInTheDocument();
  });
  it('retains the open activity dialog when its trigger moves to Profile', async () => {
    listMock.mockResolvedValue({ items: [] });
    const [overflowed, setOverflowed] = createSignal(false);
    let profile!: HTMLDivElement;
    render(() => <>
      <div ref={profile} role="group" aria-label="Profile actions" />
      <OperatorActivityButton enabled inProfile={overflowed()} profileMount={() => profile} />
    </>);
    await fireEvent.click(screen.getByRole('button', { name: 'Operator activity' }));
    const dialog = await screen.findByRole('dialog', { name: 'Operator activity' });
    setOverflowed(true);
    const trigger = await within(screen.getByRole('group', { name: 'Profile actions' })).findByRole('button', { name: 'Operator activity' });
    expect(screen.getByRole('dialog', { name: 'Operator activity' })).toBe(dialog);
    await fireEvent.click(within(dialog).getByRole('button', { name: 'Close operators' }));
    expect(trigger).toHaveFocus();
  });

  it('REQ-OPERATOR-007: shows provider-default in the existing run dropdown without Off or Medium', async () => {
    listMock.mockResolvedValue({ items: [active] });
    detailMock.mockResolvedValue({ ...active, checkpoint: null, result: null,
      inferenceSelection: { source: 'pi-native', provider: 'groq', model: 'openai/gpt-oss-20b',
        api: 'openai-completions', reasoningLevel: null, reasoningSource: 'inherited' } });
    render(() => <OperatorActivityButton enabled />);
    await fireEvent.click(screen.getByRole('button', { name: /operator activity/i }));
    await fireEvent.click(await screen.findByRole('button', { name: 'View activity-1' }));
    const inference = await screen.findByText(/Inference:.*groq.*openai\/gpt-oss-20b/);
    expect(inference.textContent).toContain('Provider default');
    expect(inference.textContent).not.toMatch(/Off|Medium|inherited Pi default|installation override/);
    expect(screen.getByText('Execution: running')).toBeTruthy();
  });

  it('renders nothing and issues no request outside enterprise', () => {
    render(() => <OperatorActivityButton enabled={false} />);
    expect(screen.queryByRole('button', { name: /operator activity/i })).toBeNull();
    expect(listMock).not.toHaveBeenCalled();
  });

  it('shows an unread badge and execution states in the overview', async () => {
    listMock.mockResolvedValue({ unreadCount: 1, workingCount: 2, items: [active, { ...active, activityId: 'activity-2', executionStatus: 'failed',
      cleanupStatus: 'stopped', collectionStatus: 'ready', attention: true, sessionId: null }] });
    render(() => <OperatorActivityButton enabled />);
    await waitFor(() => expect(screen.getByText('1')).toBeTruthy());
    await fireEvent.click(screen.getByRole('button', { name: /operator activity/i }));
    await waitFor(() => expect(screen.getByText('running')).toBeTruthy());
    expect(screen.getByText('failed')).toBeTruthy();
    expect(screen.getByText('Needs attention')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open session' }).getAttribute('href')).toContain('session-1');
    expect(screen.getByRole('button', { name: 'Cancel activity-1' })).toBeTruthy();
    expect(screen.getByRole('dialog', { name: /operator activity/i }).className).toContain('operator-activity-panel--active');
    expect(screen.getByRole('dialog', { name: /operator activity/i }).className).not.toContain('operator-activity-panel--compact');
  });

  it('REQ-OPERATOR-059: shows new summaries since last open and opening acknowledges only observed admissions', async () => {
    let unreadCount = 2;
    listMock.mockImplementation(async () => ({ items: [active], workingCount: 17,
      unreadCount, latestSequence: 2 }));
    readMock.mockImplementationOnce(async (through: number) => { expect(through).toBe(2); unreadCount = 0; return { unreadCount }; });
    render(() => <OperatorActivityButton enabled />);
    await waitFor(() => expect(screen.getByText('2')).toBeTruthy());
    expect(screen.queryByText('17')).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: /operator activity/i }));
    await waitFor(() => expect(screen.queryByText('2')).toBeNull());
    expect(readMock).toHaveBeenCalledWith(2);
    expect(detailMock).not.toHaveBeenCalled();
    await fireEvent.click(screen.getByRole('button', { name: /operator activity/i }));
    await fireEvent.click(screen.getByRole('button', { name: /operator activity/i }));
    expect(readMock).toHaveBeenCalledTimes(1);
  });

  it('REQ-OPERATOR-086: keeps the closed trigger snapshot until explicit opening', async () => {
    vi.useFakeTimers();
    let unreadCount = 1;
    listMock.mockImplementation(async () => ({ items: [active], unreadCount, latestSequence: unreadCount }));
    render(() => <OperatorActivityButton enabled />);
    await vi.advanceTimersByTimeAsync(0);
    expect(screen.getByText('1')).toBeTruthy();
    unreadCount = 3;
    await vi.advanceTimersByTimeAsync(60_000);
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('online'));
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(0);
    expect(screen.getByText('1')).toBeTruthy();
    expect(screen.queryByText('3')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('REQ-OPERATOR-040: presents concise Operators navigation with explicit refresh and dismissal', async () => {
    listMock.mockResolvedValue({ items: [] });
    render(() => <OperatorActivityButton enabled />);
    await fireEvent.click(screen.getByRole('button', { name: /operator activity/i }));
    await waitFor(() => expect(screen.getByText('No activity')).toBeTruthy());
    // Intentional approved navigation/copy contract, not component structure.
    expect(screen.getByText('Operators')).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Runs' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'My Operators' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Runs' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('button', { name: 'Refresh runs' })).toBeTruthy();
    await fireEvent.click(screen.getByRole('button', { name: 'Close operators' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('uses compact sizing for completed-only history', async () => {
    listMock.mockResolvedValue({ items: [{ ...active, executionStatus: 'completed' as const, cleanupStatus: 'stopped' as const }] });
    render(() => <OperatorActivityButton enabled />);
    await fireEvent.click(screen.getByRole('button', { name: /operator activity/i }));
    await waitFor(() => expect(screen.getByText('completed')).toBeTruthy());
    expect(screen.getByRole('dialog', { name: /operator activity/i }).className).toContain('operator-activity-panel--compact');
    expect(screen.getByRole('dialog', { name: /operator activity/i }).className).not.toContain('operator-activity-panel--active');
  });

  it('REQ-OPERATOR-086: overview changes only on manual refresh, not timer, focus or reconnect', async () => {
    vi.useFakeTimers();
    const completed = { ...active, executionStatus: 'completed' as const, cleanupStatus: 'stopped' as const };
    let item: typeof active | typeof completed = active;
    listMock.mockImplementation(async () => ({ items: [item], unreadCount: 0 }));
    render(() => <OperatorActivityButton enabled />);
    await vi.advanceTimersByTimeAsync(0);
    await fireEvent.click(screen.getByRole('button', { name: /operator activity/i }));
    await vi.advanceTimersByTimeAsync(0);
    expect(screen.getByRole('dialog', { name: /operator activity/i }).className).toContain('operator-activity-panel--active');

    item = completed;
    await vi.advanceTimersByTimeAsync(60_000);
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('online'));
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(0);
    expect(screen.getByText('running')).toBeTruthy();
    expect(screen.queryByText('completed')).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: 'Refresh runs' }));
    await vi.advanceTimersByTimeAsync(0);
    expect(screen.getByText('completed')).toBeTruthy();
    expect(screen.getByRole('dialog', { name: /operator activity/i }).className).toContain('operator-activity-panel--compact');
    expect(screen.getByRole('dialog', { name: /operator activity/i }).className).not.toContain('operator-activity-panel--active');
  });

  it('renders the panel outside the control so no filtered ancestor can contain it, anchored to the trigger', async () => {
    listMock.mockResolvedValue({ items: [] });
    const view = render(() => <OperatorActivityButton enabled />);
    const trigger = screen.getByRole('button', { name: /operator activity/i });
    trigger.getBoundingClientRect = () => ({ top: 8, bottom: 44, left: 900, right: 944,
      width: 44, height: 36, x: 900, y: 8, toJSON: () => ({}) }) as DOMRect;
    await fireEvent.click(trigger);
    await waitFor(() => expect(screen.getByText('No activity')).toBeTruthy());

    const panel = screen.getByRole('dialog', { name: /operator activity/i });
    const control = view.container.querySelector('.operator-activity-control');
    expect(control).not.toBeNull();
    expect(control!.contains(panel)).toBe(false);
    expect(panel.className).toContain('operator-activity-panel--portal');
    // jsdom reports innerWidth 1024, so the desktop branch measures the trigger rect.
    expect(panel.style.top).toBe('52px');
    expect(panel.style.right).toBe(`${1024 - 944}px`);
  });

  it('leaves the panel free of inline offsets at mobile width so the bottom-sheet rule applies', async () => {
    listMock.mockResolvedValue({ items: [] });
    const width = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { value: 480, configurable: true, writable: true });
    try {
      render(() => <OperatorActivityButton enabled />);
      await fireEvent.click(screen.getByRole('button', { name: /operator activity/i }));
      await waitFor(() => expect(screen.getByText('No activity')).toBeTruthy());

      const panel = screen.getByRole('dialog', { name: /operator activity/i });
      expect(panel.style.top).toBe('');
      expect(panel.style.right).toBe('');
    } finally {
      Object.defineProperty(window, 'innerWidth', { value: width, configurable: true, writable: true });
    }
  });

  it('closes on a width change so a measured layout cannot outlive the width it was measured at, but survives height-only resizes', async () => {
    listMock.mockResolvedValue({ items: [] });
    const width = window.innerWidth;
    const height = window.innerHeight;
    Object.defineProperty(window, 'innerWidth', { value: 1024, configurable: true, writable: true });
    try {
      render(() => <OperatorActivityButton enabled />);
      const trigger = screen.getByRole('button', { name: /operator activity/i });
      await fireEvent.click(trigger);
      await waitFor(() => expect(screen.getByText('No activity')).toBeTruthy());
      expect(screen.getByRole('dialog', { name: /operator activity/i })).toBeVisible();
      expect(trigger).toHaveAttribute('aria-expanded', 'true');

      // Height-only resize: on-screen keyboard or URL bar, nothing measured changed.
      Object.defineProperty(window, 'innerHeight', { value: height - 260, configurable: true, writable: true });
      window.dispatchEvent(new Event('resize'));
      expect(screen.getByText('No activity')).toBeTruthy();
      expect(screen.getByRole('dialog', { name: /operator activity/i })).toBeVisible();
      expect(trigger).toHaveAttribute('aria-expanded', 'true');

      Object.defineProperty(window, 'innerWidth', { value: 480, configurable: true, writable: true });
      window.dispatchEvent(new Event('resize'));
      await waitFor(() => expect(screen.queryByText('No activity')).toBeNull());
      expect(screen.queryByRole('dialog', { name: /operator activity/i })).toBeNull();
      expect(trigger).toHaveAttribute('aria-expanded', 'false');
    } finally {
      Object.defineProperty(window, 'innerWidth', { value: width, configurable: true, writable: true });
      Object.defineProperty(window, 'innerHeight', { value: height, configurable: true, writable: true });
    }
  });

  it('REQ-OPERATOR-033 AC3: moves focus into the portalled panel and returns it to the trigger on dismissal', async () => {
    listMock.mockResolvedValue({ items: [] });
    render(() => <OperatorActivityButton enabled />);
    const trigger = screen.getByRole('button', { name: /operator activity/i });
    await fireEvent.click(trigger);
    await waitFor(() => expect(screen.getByText('No activity')).toBeTruthy());

    const panel = screen.getByRole('dialog', { name: /operator activity/i });
    await waitFor(() => expect(document.activeElement).toBe(panel));
    await fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByText('No activity')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('keeps the portalled panel open when its own content is clicked', async () => {
    listMock.mockResolvedValue({ items: [] });
    render(() => <OperatorActivityButton enabled />);
    await fireEvent.click(screen.getByRole('button', { name: /operator activity/i }));
    await waitFor(() => expect(screen.getByText('No activity')).toBeTruthy());

    await fireEvent.mouseDown(screen.getByRole('dialog', { name: /operator activity/i }));
    expect(screen.getByText('No activity')).toBeTruthy();
  });

  it('ignores a superseded opening response when refreshing runs during loading', async () => {
    listMock.mockResolvedValue({ items: [], unreadCount: 1 });
    render(() => <OperatorActivityButton enabled />);
    expect(await screen.findByText('1')).toBeVisible();
    let release!: () => void;
    const opening = new Promise<void>(resolve => { release = resolve; });
    listMock.mockImplementationOnce(async () => {
      await opening;
      return { items: [], unreadCount: 2, latestSequence: 2 };
    }).mockResolvedValue({ items: [active] });
    await fireEvent.click(screen.getByRole('button', { name: /operator activity/i }));
    expect(await screen.findByText('Loading activity…')).toBeVisible();
    await fireEvent.click(screen.getByRole('button', { name: 'Refresh runs' }));
    expect(await screen.findByText('running')).toBeVisible();
    release();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(screen.getByText('running')).toBeVisible();
    expect(readMock).not.toHaveBeenCalled();
  });

  it('does not present request failures as empty and supports retry, outside-click and Escape dismissal', async () => {
    listMock.mockRejectedValue(new Error('offline'));
    render(() => <OperatorActivityButton enabled />);
    const trigger = screen.getByRole('button', { name: /operator activity/i });
    await fireEvent.click(trigger);
    await waitFor(() => expect(screen.getByText('Activity unavailable')).toBeTruthy());
    expect(screen.queryByText('No activity')).toBeNull();
    listMock.mockResolvedValue({ items: [] });
    await fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.getByText('No activity')).toBeTruthy());
    await fireEvent.mouseDown(document.body);
    expect(screen.queryByText('No activity')).toBeNull();
    await fireEvent.click(trigger);
    await waitFor(() => expect(screen.getByText('No activity')).toBeTruthy());
    await fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByText('No activity')).toBeNull();
  });
});


describe('REQ-OPERATOR-027: readable owned activity and bounded history', () => {
  it('shows trusted name, admitted task context and progress without making an old terminal observation an alert', async () => {
    listMock.mockResolvedValue({ items: [{ ...active, operatorName: 'Renovate Dispatcher', context: 'owner/repo · PR #42',
      progress: 'Checking compatibility', executionStatus: 'completed', attention: false, updatedAt: 1 }] });
    render(() => <OperatorActivityButton enabled />);
    await fireEvent.click(screen.getByRole('button', { name: /operator activity/i }));
    await waitFor(() => expect(within(screen.getByRole('article')).getByText('Renovate Dispatcher')).toBeTruthy());
    expect(screen.getByText('owner/repo · PR #42')).toBeTruthy();
    expect(screen.getByText('Checking compatibility')).toBeTruthy();
    expect(screen.queryByText('Needs attention')).toBeNull();
    expect(screen.queryByRole('link', { name: 'View result' })).toBeNull();
  });

  it('REQ-OPERATOR-027: labels an old working observation as stale but reserves attention for an explicit signal', async () => {
    listMock.mockResolvedValue({ items: [{ ...active, updatedAt: 1, attention: false }] });
    render(() => <OperatorActivityButton enabled />);
    await fireEvent.click(screen.getByRole('button', { name: /operator activity/i }));
    await waitFor(() => expect(screen.getByText(/Last observation may be stale/)).toBeTruthy());
    expect(screen.queryByText('Needs attention')).toBeNull();
  });

  it('pages five retained owned entries without changing unread status', async () => {
    const items = Array.from({ length: 12 }, (_, i) => ({ ...active, activityId: `activity-${i + 1}` }));
    listMock.mockImplementation(async (after: string | null) => ({
      items: after === 'activity-10' ? items.slice(10) : after === 'activity-5' ? items.slice(5, 10) : items.slice(0, 5),
      nextCursor: after === 'activity-10' ? null : after === 'activity-5' ? 'activity-10' : 'activity-5', workingCount: 12,
      unreadCount: 0, latestSequence: 12 }));
    render(() => <OperatorActivityButton enabled />);
    await waitFor(() => expect(listMock).toHaveBeenCalled());
    await fireEvent.click(screen.getByRole('button', { name: /operator activity/i }));
    await waitFor(() => expect(screen.getAllByRole('article')).toHaveLength(5));
    expect(screen.getByRole('button', { name: 'View activity-1' })).toBeTruthy();
    await fireEvent.click(screen.getByRole('button', { name: 'Load 5 more' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'View activity-6' })).toBeTruthy());
    expect(screen.getAllByRole('article')).toHaveLength(5);
    expect(screen.queryByRole('button', { name: 'View activity-1' })).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: 'Newer 5' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'View activity-1' })).toBeTruthy());
    expect(screen.queryByText('12')).toBeNull();
  });

  it('REQ-OPERATOR-027: trigger dismissal resets older history and selected detail on reopen', async () => {
    const items = Array.from({ length: 6 }, (_, i) => ({ ...active, activityId: `activity-${i + 1}` }));
    listMock.mockImplementation(async (after: string | null) => ({
      items: after ? items.slice(5) : items.slice(0, 5), nextCursor: after ? null : 'activity-5', workingCount: 6 }));
    detailMock.mockResolvedValue({ ...active, executionStatus: 'completed', checkpoint: null, result: { verdict: 'reviewed' } });
    render(() => <OperatorActivityButton enabled />);
    const trigger = screen.getByRole('button', { name: /operator activity/i });
    await fireEvent.click(trigger);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Load 5 more' })).toBeTruthy());
    await fireEvent.click(screen.getByRole('button', { name: 'Load 5 more' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'View activity-6' })).toBeTruthy());
    await fireEvent.click(trigger);
    await fireEvent.click(trigger);
    await waitFor(() => expect(screen.getByRole('button', { name: 'View activity-1' })).toBeTruthy());
    expect(screen.queryByRole('button', { name: 'Newer 5' })).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: 'View activity-1' }));
    await waitFor(() => expect(screen.getByText('Conclusion: reviewed')).toBeTruthy());
    await fireEvent.click(trigger);
    await fireEvent.click(trigger);
    await waitFor(() => expect(screen.getByRole('button', { name: 'View activity-1' })).toBeTruthy());
    expect(screen.queryByText('Conclusion: reviewed')).toBeNull();
  });

  it('keeps the older page stable until explicit navigation reads newer activity', async () => {
    vi.useFakeTimers();
    let history = Array.from({ length: 12 }, (_, i) => ({ ...active, activityId: `activity-${i + 1}` }));
    listMock.mockImplementation(async (after: string | null) => {
      const start = after ? history.findIndex(item => item.activityId === after) + 1 : 0;
      const items = history.slice(start, start + 5);
      return { items, nextCursor: start + 5 < history.length ? items[items.length - 1].activityId : null,
        workingCount: history.length, unreadCount: 0 };
    });
    const visibleActivities = () => screen.getAllByRole('button', { name: /^View activity-/ }).map(button => button.getAttribute('aria-label'));
    render(() => <OperatorActivityButton enabled />);
    await vi.advanceTimersByTimeAsync(0);
    await fireEvent.click(screen.getByRole('button', { name: /operator activity/i }));
    await vi.advanceTimersByTimeAsync(0);
    await fireEvent.click(screen.getByRole('button', { name: 'Load 5 more' }));
    await vi.advanceTimersByTimeAsync(0);
    const olderPage = ['View activity-6', 'View activity-7', 'View activity-8', 'View activity-9', 'View activity-10'];
    expect(visibleActivities()).toEqual(olderPage);
    history = [{ ...active, activityId: 'activity-new' }, ...history];
    await vi.advanceTimersByTimeAsync(15_000);
    expect(visibleActivities()).toEqual(olderPage);
    await fireEvent.click(screen.getByRole('button', { name: 'Load 5 more' }));
    await vi.advanceTimersByTimeAsync(0);
    expect(visibleActivities()).toEqual(['View activity-11', 'View activity-12']);
    await fireEvent.click(screen.getByRole('button', { name: 'Newer 5' }));
    await vi.advanceTimersByTimeAsync(0);
    expect(visibleActivities()).toEqual(olderPage);
    await fireEvent.click(screen.getByRole('button', { name: 'Newer 5' }));
    await vi.advanceTimersByTimeAsync(0);
    expect(visibleActivities()).toEqual(['View activity-new', 'View activity-1', 'View activity-2', 'View activity-3', 'View activity-4']);
    expect(screen.getAllByRole('article')).toHaveLength(5);
  });

  it('REQ-OPERATOR-057: manually refreshes selected detail without leaving the result view', async () => {
    vi.useFakeTimers();
    let currentDetail: OperatorActivityDetail = { ...active, checkpoint: null, result: null };
    listMock.mockImplementation(async () => ({ items: [currentDetail] }));
    detailMock.mockImplementation(async () => currentDetail);
    render(() => <OperatorActivityButton enabled />);
    await vi.advanceTimersByTimeAsync(0);
    await fireEvent.click(screen.getByRole('button', { name: /operator activity/i }));
    await vi.advanceTimersByTimeAsync(0);
    await fireEvent.click(screen.getByRole('button', { name: 'View activity-1' }));
    await vi.advanceTimersByTimeAsync(0);
    expect(screen.getByText('Execution: running')).toBeTruthy();
    expect(screen.getByText('Result pending')).toBeTruthy();
    currentDetail = { ...currentDetail, executionStatus: 'completed', cleanupStatus: 'stopped',
      collectionStatus: 'ready', result: { verdict: 'reviewed' } };
    await vi.advanceTimersByTimeAsync(60_000);
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('online'));
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(0);
    expect(screen.getByText('Execution: running')).toBeTruthy();
    expect(screen.getByText('Result pending')).toBeTruthy();
    await fireEvent.click(screen.getByRole('button', { name: 'Refresh runs' }));
    await vi.advanceTimersByTimeAsync(0);
    expect(screen.getByText('activity-1')).toBeTruthy();
    expect(screen.getByText('Activity ID:')).toBeTruthy();
    expect(screen.getByText('Execution: completed')).toBeTruthy();
    expect(screen.getByText('Cleanup: stopped')).toBeTruthy();
    expect(screen.getByText('Collection: ready')).toBeTruthy();
    expect(screen.getByText('Conclusion: reviewed')).toBeTruthy();
    expect(screen.queryByText('Result pending')).toBeNull();
    expect(screen.getByRole('button', { name: 'Back to activities' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /collect|restart|retry activity/i })).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: 'Back to activities' }));
    expect(screen.getByText('completed')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open session' }).getAttribute('href')).toBe('/app?session=session-1');
  });

  it('REQ-OPERATOR-033 AC4: failed manual detail refresh is unavailable until explicit retry', async () => {
    vi.useFakeTimers();
    let unavailable = false;
    listMock.mockResolvedValue({ items: [active] });
    detailMock.mockImplementation(async () => {
      if (unavailable) throw new Error('denied');
      return { ...active, executionStatus: 'completed', checkpoint: null, result: { verdict: 'reviewed' } };
    });
    render(() => <OperatorActivityButton enabled />);
    await vi.advanceTimersByTimeAsync(0);
    await fireEvent.click(screen.getByRole('button', { name: /operator activity/i }));
    await vi.advanceTimersByTimeAsync(0);
    await fireEvent.click(screen.getByRole('button', { name: 'View activity-1' }));
    await vi.advanceTimersByTimeAsync(0);
    expect(screen.getByText('Conclusion: reviewed')).toBeTruthy();
    unavailable = true;
    await fireEvent.click(screen.getByRole('button', { name: 'Refresh runs' }));
    await vi.advanceTimersByTimeAsync(0);
    expect(screen.getByText('Activity detail unavailable')).toBeTruthy();
    expect(screen.queryByText('Conclusion: reviewed')).toBeNull();
    unavailable = false;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(screen.getByText('Activity detail unavailable')).toBeTruthy();
    await fireEvent.click(screen.getByRole('button', { name: 'Retry detail' }));
    await vi.advanceTimersByTimeAsync(0);
    expect(screen.getByText('Conclusion: reviewed')).toBeTruthy();
    expect(screen.queryByText('Activity detail unavailable')).toBeNull();
    expect(screen.getByRole('button', { name: 'Back to activities' })).toBeTruthy();
  });

  it('REQ-OPERATOR-057 AC3: retains explicit attention through overview detail and back navigation', async () => {
    const item = { ...active, executionStatus: 'completed', attention: true, updatedAt: 1 };
    listMock.mockResolvedValue({ items: [item] });
    detailMock.mockResolvedValue({ ...item, checkpoint: null, result: null });
    render(() => <OperatorActivityButton enabled />);
    await fireEvent.click(screen.getByRole('button', { name: /operator activity/i }));
    expect(await screen.findByText('Needs attention')).toBeTruthy();
    await fireEvent.click(screen.getByRole('button', { name: 'View activity-1' }));
    expect(await screen.findByText('Execution: completed')).toBeTruthy();
    expect(screen.getByText('Needs attention')).toBeTruthy();
    expect(screen.getByText('Result unavailable')).toBeTruthy();
    expect(screen.queryByText(/Last observation may be stale/)).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: 'Back to activities' }));
    expect(screen.getByText('Needs attention')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open session' }).getAttribute('href')).toBe('/app?session=session-1');
  });

  it.each(['running', 'completed'])('REQ-OPERATOR-057 AC3: old %s detail never infers attention from age alone', async (executionStatus) => {
    const item = { ...active, executionStatus, updatedAt: 1, attention: false };
    listMock.mockResolvedValue({ items: [item] });
    detailMock.mockResolvedValue({ ...item, checkpoint: null, result: null });
    render(() => <OperatorActivityButton enabled />);
    await fireEvent.click(screen.getByRole('button', { name: /operator activity/i }));
    await fireEvent.click(await screen.findByRole('button', { name: 'View activity-1' }));
    expect(await screen.findByText(`Execution: ${executionStatus}`)).toBeTruthy();
    expect(screen.queryByText('Needs attention')).toBeNull();
    if (executionStatus === 'running') expect(screen.getByText(/Last observation may be stale/)).toBeTruthy();
    else expect(screen.queryByText(/Last observation may be stale/)).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: 'Back to activities' }));
    expect(screen.queryByText('Needs attention')).toBeNull();
  });

  it('REQ-OPERATOR-057 AC7: source-less activity detail omits source and session links', async () => {
    const item = { ...active, source: null, sessionId: null, executionStatus: 'completed' as const,
      cleanupStatus: 'unknown' as const, collectionStatus: 'ready' as const };
    listMock.mockResolvedValue({ items: [item] });
    detailMock.mockResolvedValue({ ...item, checkpoint: null, result: { verdict: 'incomplete' } });
    render(() => <OperatorActivityButton enabled />);
    await fireEvent.click(screen.getByRole('button', { name: /operator activity/i }));
    const row = await screen.findByRole('article');
    expect(within(row).getByText('completed')).toBeVisible();
    expect(within(row).queryAllByRole('link')).toHaveLength(0);
    await fireEvent.click(within(row).getByRole('button', { name: 'View activity-1' }));
    expect(await screen.findByText('Conclusion: incomplete')).toBeVisible();
    const detail = within(screen.getByRole('dialog', { name: /operator activity/i }));
    expect(detail.getByText('Execution: completed')).toBeVisible();
    expect(detail.getByText('Cleanup: unknown')).toBeVisible();
    expect(detail.getByText('Collection: ready')).toBeVisible();
    // This result has no result-owned links either: any anchor would invent navigation.
    expect(detail.queryAllByRole('link')).toHaveLength(0);
    expect(detail.queryByText('Repository dispatch')).toBeNull();
    await fireEvent.click(detail.getByRole('button', { name: 'Back to activities' }));
    expect(await screen.findByRole('button', { name: 'View activity-1' })).toBeVisible();
    expect(within(screen.getByRole('article')).queryAllByRole('link')).toHaveLength(0);
  });

  it('opens an in-app owner-scoped readable result, with diagnostics and a way back, without collecting or restarting', async () => {
    listMock.mockResolvedValue({ items: [active] });
    detailMock.mockResolvedValue({ ...active, executionStatus: 'completed', cleanupStatus: 'unknown',
      collectionStatus: 'consumed', checkpoint: { stage: 'review' }, result: { verdict: 'incomplete' } });
    render(() => <OperatorActivityButton enabled />);
    await fireEvent.click(screen.getByRole('button', { name: /operator activity/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'View activity-1' })).toBeTruthy());
    await fireEvent.click(screen.getByRole('button', { name: 'View activity-1' }));
    await waitFor(() => expect(screen.getByText(/incomplete/)).toBeTruthy());
    expect(screen.getByText('Execution: completed')).toBeTruthy();
    expect(screen.getByText('Cleanup: unknown')).toBeTruthy();
    expect(screen.getByText('Collection: consumed')).toBeTruthy();
    expect(screen.getByText('Checkpoint saved. Work may still be in progress.')).toBeTruthy();
    expect(detailMock).toHaveBeenCalledWith('activity-1');
    expect(cancelMock).not.toHaveBeenCalled();
    await fireEvent.click(screen.getByRole('button', { name: 'Back to activities' }));
    expect(screen.getByRole('button', { name: 'View activity-1' })).toBeTruthy();
  });

  it('REQ-OPERATOR-085: renders confirmed SDK release without an unknown or stopped cleanup label', async () => {
    const item = { ...active, operatorId: 'dispatcher', executionStatus: 'completed', cleanupStatus: 'released',
      collectionStatus: 'consumed', sessionId: null };
    listMock.mockResolvedValue({ items: [item] });
    detailMock.mockResolvedValue({ ...item, sdkCleanupReleased: true, checkpoint: null,
      result: { verdict: 'completed assessment' } });
    render(() => <OperatorActivityButton enabled />);
    await fireEvent.click(screen.getByRole('button', { name: /operator activity/i }));
    await fireEvent.click(await screen.findByRole('button', { name: 'View activity-1' }));
    expect(await screen.findByText('Cleanup: SDK release confirmed')).toBeTruthy();
    expect(screen.getByText('Execution: completed')).toBeTruthy();
    expect(screen.getByText('Collection: consumed')).toBeTruthy();
    expect(screen.getByText(/completed assessment/)).toBeTruthy();
    expect(screen.queryByText('Cleanup: unknown')).toBeNull();
    expect(screen.queryByText('Cleanup: stopped')).toBeNull();
  });

  it('REQ-OPERATOR-085: pending cleanup is not rendered as confirmed release', async () => {
    const item = { ...active, operatorId: 'dispatcher', executionStatus: 'completed', cleanupStatus: 'pending',
      collectionStatus: 'consumed', sessionId: null };
    listMock.mockResolvedValue({ items: [item] });
    detailMock.mockResolvedValue({ ...item, sdkCleanupReleased: false, checkpoint: null,
      result: { verdict: 'completed assessment' } });
    render(() => <OperatorActivityButton enabled />);
    await fireEvent.click(screen.getByRole('button', { name: /operator activity/i }));
    await fireEvent.click(await screen.findByRole('button', { name: 'View activity-1' }));
    expect(await screen.findByText('Cleanup: pending')).toBeTruthy();
    expect(screen.getByText(/completed assessment/)).toBeTruthy();
    expect(screen.queryByText('Cleanup: SDK release confirmed')).toBeNull();
    expect(screen.queryByText('Cleanup: stopped')).toBeNull();
  });

  it('shows pending, unknown and inaccessible detail states without a replay action', async () => {
    listMock.mockResolvedValue({ items: [active] });
    detailMock.mockResolvedValueOnce({ ...active, checkpoint: null, result: null })
      .mockResolvedValueOnce({ ...active, executionStatus: 'unknown', checkpoint: null, result: null })
      .mockRejectedValueOnce(new Error('denied'));
    render(() => <OperatorActivityButton enabled />);
    await fireEvent.click(screen.getByRole('button', { name: /operator activity/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'View activity-1' })).toBeTruthy());
    for (const message of ['Result pending', 'Outcome unknown', 'Activity detail unavailable']) {
      await fireEvent.click(screen.getByRole('button', { name: 'View activity-1' }));
      await waitFor(() => expect(screen.getByText(message)).toBeTruthy());
      expect(screen.queryByRole('button', { name: /retry activity|restart activity/i })).toBeNull();
      await fireEvent.click(screen.getByRole('button', { name: 'Back to activities' }));
    }
  });
  it('REQ-OPERATOR-033: distinguishes failed and completed-without-result outcomes from pending work', async () => {
    listMock.mockResolvedValue({ items: [active] });
    detailMock.mockResolvedValueOnce({ ...active, executionStatus: 'failed', checkpoint: null, result: null })
      .mockResolvedValueOnce({ ...active, executionStatus: 'completed', collectionStatus: 'consumed', checkpoint: null, result: null });
    render(() => <OperatorActivityButton enabled />);
    await fireEvent.click(screen.getByRole('button', { name: /operator activity/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'View activity-1' })).toBeTruthy());
    await fireEvent.click(screen.getByRole('button', { name: 'View activity-1' }));
    await waitFor(() => expect(screen.getByText('Activity failed without a result')).toBeTruthy());
    await fireEvent.click(screen.getByRole('button', { name: 'Back to activities' }));
    await fireEvent.click(screen.getByRole('button', { name: 'View activity-1' }));
    await waitFor(() => expect(screen.getByText('Result unavailable')).toBeTruthy());
    expect(screen.getByText('Collection: consumed')).toBeTruthy();
  });

  it('REQ-OPERATOR-057: presents original Review lane findings and incomplete reports as readable evidence, not raw JSON', async () => {
    listMock.mockResolvedValue({ items: [active] });
    detailMock.mockResolvedValue({ ...active, executionStatus: 'completed', checkpoint: null,
      // Published Review contract: host/__tests__/operator-boundary-action.test.js, not the legacy native fixture.
      result: { schemaVersion: 1, activityId: 'activity-1', status: 'incomplete', cleanup: 'unknown',
        operationId: 'private-id', originalReports: [
          { lane: 'code-reviewer', findings: [
            { id: 'unresolved', lane: 'code-reviewer', message: 'Unsafe redirect', secret: 'do-not-render' }] },
          { lane: 'spec-reviewer', findings: [] }],
        history: { clear: false, findings: [{ id: 'unresolved', message: 'Unsafe redirect' }] },
        presentation: { check: { conclusion: 'failure', summary: 'Redirect escapes approved host' } } } });
    render(() => <OperatorActivityButton enabled />);
    await fireEvent.click(screen.getByRole('button', { name: /operator activity/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'View activity-1' })).toBeTruthy());
    await fireEvent.click(screen.getByRole('button', { name: 'View activity-1' }));
    await waitFor(() => expect(screen.getByText('Unsafe redirect')).toBeTruthy());
    expect(screen.getByText('Review: Redirect escapes approved host')).toBeTruthy();
    expect(screen.getByText('Review check failed. Findings require attention.')).toBeTruthy();
    expect(screen.getByText(/Review reports incomplete/)).toBeTruthy();
    expect(screen.queryByText(/do-not-render|private-id/)).toBeNull();
    expect(screen.queryByRole('link', { name: 'View result' })).toBeNull();
  });

  it('REQ-OPERATOR-057: presents every Review report, omission and finding without hiding later evidence', async () => {
    listMock.mockResolvedValue({ items: [active] });
    detailMock.mockResolvedValue({ ...active, executionStatus: 'completed', checkpoint: null,
      result: { originalReports: Array.from({ length: 17 }, (_, i) => ({ lane: `lane-${i}`,
        omissions: i === 16 ? Array.from({ length: 21 }, (_, j) => `Omission ${j}`) : [],
        findings: i === 16 ? Array.from({ length: 51 }, (_, j) => ({ message: `Finding ${j}` })) : [] })) } });
    render(() => <OperatorActivityButton enabled />);
    await fireEvent.click(screen.getByRole('button', { name: /operator activity/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'View activity-1' })).toBeTruthy());
    await fireEvent.click(screen.getByRole('button', { name: 'View activity-1' }));
    await waitFor(() => expect(screen.getByText('lane-16')).toBeTruthy());
    expect(screen.getByText('Missing: Omission 20')).toBeTruthy();
    expect(screen.getByText('Finding 50')).toBeTruthy();
  });

  it('REQ-OPERATOR-057: keeps early and late Review findings and omissions readable together', async () => {
    listMock.mockResolvedValue({ items: [active] });
    detailMock.mockResolvedValue({ ...active, executionStatus: 'completed', checkpoint: null,
      result: { originalReports: [
        { lane: 'code-reviewer', omissions: ['Missing security check'], findings: [{ message: 'Unsafe redirect' }] },
        { lane: 'spec-reviewer', omissions: [], findings: [] },
        { lane: 'doc-updater', omissions: ['Missing migration note'], findings: [{ message: 'Outdated recovery step' }] },
      ] } });
    render(() => <OperatorActivityButton enabled />);
    await fireEvent.click(screen.getByRole('button', { name: /operator activity/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'View activity-1' })).toBeTruthy());
    await fireEvent.click(screen.getByRole('button', { name: 'View activity-1' }));
    await waitFor(() => expect(screen.getByText('Unsafe redirect')).toBeTruthy());
    expect(screen.getByText('Outdated recovery step')).toBeTruthy();
    expect(screen.getByText('Missing: Missing security check')).toBeTruthy();
    expect(screen.getByText('Missing: Missing migration note')).toBeTruthy();
  });

  it('REQ-OPERATOR-057: marks unreadable Review evidence explicitly without exposing unsafe text', async () => {
    listMock.mockResolvedValue({ items: [active] });
    detailMock.mockResolvedValue({ ...active, executionStatus: 'completed', checkpoint: null,
      result: { originalReports: [{ lane: 'code-reviewer', omissions: ['x'.repeat(1001)],
        findings: [{ message: 'y'.repeat(1001) }, { title: 'Known finding', description: 'z'.repeat(1001) }] }] } });
    render(() => <OperatorActivityButton enabled />);
    await fireEvent.click(screen.getByRole('button', { name: /operator activity/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'View activity-1' })).toBeTruthy());
    await fireEvent.click(screen.getByRole('button', { name: 'View activity-1' }));
    await waitFor(() => expect(screen.getByText('Missing: Content unavailable (not safely readable)')).toBeTruthy());
    expect(screen.getAllByText('Content unavailable (not safely readable)')).toHaveLength(2);
    expect(screen.getByText('Known finding')).toBeTruthy();
    expect(screen.queryByText('x'.repeat(1001))).toBeNull();
    expect(screen.queryByText('y'.repeat(1001))).toBeNull();
    expect(screen.queryByText('z'.repeat(1001))).toBeNull();
  });

  it('REQ-OPERATOR-057: reads the compiler-produced native Conductor reports variant', async () => {
    listMock.mockResolvedValue({ items: [active] });
    // src/__tests__/operators/loader-runtime.test.ts: compiled /conductor-bundle result.
    detailMock.mockResolvedValue({ ...active, executionStatus: 'completed', checkpoint: null,
      result: { operationId: 'review-generation-1', cleanup: 'stopped', reports: [
        { lane: 'code-reviewer', packetDigest: 'a'.repeat(64), generation: 1, complete: true,
          omissions: [], findings: [{ message: 'Resolve alert' }] },
        { lane: 'spec-reviewer', complete: true, omissions: [], findings: [] }] } });
    render(() => <OperatorActivityButton enabled />);
    await fireEvent.click(screen.getByRole('button', { name: /operator activity/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'View activity-1' })).toBeTruthy());
    await fireEvent.click(screen.getByRole('button', { name: 'View activity-1' }));
    await waitFor(() => expect(screen.getByText('Resolve alert')).toBeTruthy());
    expect(screen.getByText('Reported cleanup: stopped')).toBeTruthy();
    expect(screen.queryByText(/review-generation-1|packetDigest/)).toBeNull();
  });

  it('REQ-OPERATOR-057: reads the cited Dispatcher compatibility assessment without equating safe with merge readiness', async () => {
    listMock.mockResolvedValue({ items: [active] });
    detailMock.mockResolvedValueOnce({ ...active, executionStatus: 'completed', checkpoint: null,
      result: { repository: 'nikolanovoselec/komodo', pullRequest: 1299, privateToken: 'do-not-render',
        assessment: { classification: 'unknown', observedHead: 'b'.repeat(40), baseSha: 'a'.repeat(40),
          checks: { state: 'unconfigured', observedHead: 'b'.repeat(40) },
          compatibility: 'The agent configuration change could not be established.',
          reasons: ['Upstream migration guidance is inconclusive'], gaps: ['Agent command not verified'],
          citations: [{ kind: 'guide', source: 'https://github.com/amir20/dozzle/guide',
            quote: 'Start the agent with its agent command.' }] } } })
      .mockResolvedValueOnce({ ...active, executionStatus: 'completed', checkpoint: null,
        result: { repository: 'nikolanovoselec/komodo', pullRequest: 1299, privateToken: 'do-not-render',
          assessment: { classification: 'safe', observedHead: 'b'.repeat(40), baseSha: 'a'.repeat(40),
            checks: { state: 'passing', observedHead: 'b'.repeat(40) },
            compatibility: 'The documented default configuration remains compatible.',
            reasons: ['Release and guide support compatibility'], gaps: [],
            citations: [{ kind: 'release', source: 'https://github.com/amir20/dozzle/releases/tag/v11.1.2',
              quote: 'No default configuration changes are required.' }] } } });
    render(() => <OperatorActivityButton enabled />);
    await fireEvent.click(screen.getByRole('button', { name: /operator activity/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'View activity-1' })).toBeTruthy());
    await fireEvent.click(screen.getByRole('button', { name: 'View activity-1' }));
    await waitFor(() => expect(screen.getByText(/agent configuration change could not be established/i)).toBeTruthy());
    expect(screen.getByText(/Upstream migration guidance is inconclusive/)).toBeTruthy();
    expect(screen.getByText(/Agent command not verified/)).toBeTruthy();
    expect(screen.getByText(/Start the agent with its agent command/)).toBeTruthy();
    expect(screen.getByText(/Checks? unconfigured/)).toBeTruthy();
    expect(screen.queryByText(/do-not-render/)).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: 'Back to activities' }));
    await fireEvent.click(screen.getByRole('button', { name: 'View activity-1' }));
    await waitFor(() => expect(screen.getByText(/documented default configuration remains compatible/)).toBeTruthy());
    expect(screen.getByText(/not merge authorization/i)).toBeTruthy();
    expect(screen.queryByText(/do-not-render/)).toBeNull();
  });

  it('REQ-OPERATOR-057: distinguishes unsafe assessment and refuses malformed or unreadable evidence', async () => {
    listMock.mockResolvedValue({ items: [active] });
    detailMock.mockResolvedValueOnce({ ...active, executionStatus: 'completed', checkpoint: null,
      result: { assessment: { classification: 'unsafe', compatibility: 'Agent command requires migration.',
        reasons: ['Breaking command change'], gaps: ['New configuration not verified'],
        checks: { state: 'failing' }, citations: [{ kind: 'guide', source: 'source', quote: 'secret\u0000content' }] } } })
      .mockResolvedValueOnce({ ...active, executionStatus: 'completed', checkpoint: null,
        result: { assessment: { classification: 'safe', compatibility: 'Unsubstantiated',
          reasons: ['x'.repeat(1001)], gaps: [], checks: { state: 'passing' },
          citations: [{ kind: 'release', source: 'source', quote: 'Bad\u0000citation' }] } } })
      .mockResolvedValueOnce({ ...active, executionStatus: 'completed', checkpoint: null,
        result: { assessment: { classification: ['safe'], compatibility: 'Not independently safe',
          reasons: ['No evidence'], gaps: [], checks: { state: 'passing' }, citations: [] } } });
    render(() => <OperatorActivityButton enabled />);
    await fireEvent.click(screen.getByRole('button', { name: /operator activity/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'View activity-1' })).toBeTruthy());
    await fireEvent.click(screen.getByRole('button', { name: 'View activity-1' }));
    await waitFor(() => expect(screen.getByText(/Agent command requires migration/)).toBeTruthy());
    expect(screen.getByText(/Compatibility: unsafe/i)).toBeTruthy();
    expect(screen.getByText(/Breaking command change/)).toBeTruthy();
    expect(screen.getByText(/New configuration not verified/)).toBeTruthy();
    expect(screen.queryByText(/secret.*content/)).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: 'Back to activities' }));
    await fireEvent.click(screen.getByRole('button', { name: 'View activity-1' }));
    await waitFor(() => expect(screen.getByText(/Result format unavailable/)).toBeTruthy());
    expect(screen.queryByText(/Unsubstantiated|Bad.*citation/)).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: 'Back to activities' }));
    await fireEvent.click(screen.getByRole('button', { name: 'View activity-1' }));
    await waitFor(() => expect(screen.getByText(/Result format unavailable/)).toBeTruthy());
    expect(screen.queryByText(/Not independently safe|Compatibility: SAFE/)).toBeNull();
  });

  it('REQ-OPERATOR-057: summarizes the actual Dispatcher assessment and rejects opaque result bytes', async () => {
    listMock.mockResolvedValue({ items: [active] });
    // Settled data-assessment shape persisted by src/operators/activity.ts (dispatcher-production test).
    const assessment = { repository: 'owner/repo', pullRequest: 17, observedHead: 'b'.repeat(40), readOnly: true,
      evidence: { complete: false, stale: false, truncated: true, bot: 'renovate[bot]' },
      bounds: { files: 3, checks: 76 }, unknownField: 'secret-data' };
    detailMock.mockResolvedValueOnce({ ...active, executionStatus: 'completed', checkpoint: null, result: assessment })
      .mockResolvedValueOnce({ ...active, executionStatus: 'completed', checkpoint: null,
        result: { ...assessment, summary: 'Needs a migration check' } })
      .mockResolvedValueOnce({ ...active, executionStatus: 'failed', checkpoint: null,
        result: { code: 'CONDUCTOR_REVIEW_FAILED', credential: 'secret-data' } });
    render(() => <OperatorActivityButton enabled />);
    await fireEvent.click(screen.getByRole('button', { name: /operator activity/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'View activity-1' })).toBeTruthy());
    await fireEvent.click(screen.getByRole('button', { name: 'View activity-1' }));
    await waitFor(() => expect(screen.getByText('owner/repo · PR #17')).toBeTruthy());
    expect(screen.getByText('Observed author: renovate[bot]')).toBeTruthy();
    expect(screen.getByText(/Evidence incomplete/)).toBeTruthy();
    expect(screen.getByText(/Evidence truncated/)).toBeTruthy();
    expect(screen.queryByText('secret-data')).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: 'Back to activities' }));
    await fireEvent.click(screen.getByRole('button', { name: 'View activity-1' }));
    await waitFor(() => expect(screen.getByText('Needs a migration check')).toBeTruthy());
    await fireEvent.click(screen.getByRole('button', { name: 'Back to activities' }));
    await fireEvent.click(screen.getByRole('button', { name: 'View activity-1' }));
    await waitFor(() => expect(screen.getByText(/CONDUCTOR_REVIEW_FAILED/)).toBeTruthy());
    expect(screen.queryByText('secret-data')).toBeNull();
  });

  it('REQ-OPERATOR-027: offers a safe return to newest if retention evicts the page cursor', async () => {
    const items = Array.from({ length: 5 }, (_, i) => ({ ...active, activityId: `activity-${i + 1}` }));
    listMock.mockImplementation(async (after: string | null) => {
      if (after) throw new Error('Activity history changed');
      return { items, nextCursor: 'activity-5', workingCount: 5 };
    });
    render(() => <OperatorActivityButton enabled />);
    await fireEvent.click(screen.getByRole('button', { name: /operator activity/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Load 5 more' })).toBeTruthy());
    await fireEvent.click(screen.getByRole('button', { name: 'Load 5 more' }));
    await waitFor(() => expect(screen.getByText('Activity unavailable')).toBeTruthy());
    await fireEvent.click(screen.getByRole('button', { name: 'Return to newest' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'View activity-1' })).toBeTruthy());
    expect(screen.queryByRole('button', { name: 'Newer 5' })).toBeNull();
  });

});


describe('REQ-OPERATOR-027: repository-only Dispatcher result presentation', () => {
  it('REQ-OPERATOR-057: distinguishes absent decisions from unreadable content and shows the reported deferral reason', async () => {
    listMock.mockResolvedValue({ items: [active] });
    detailMock.mockResolvedValue({ ...active, executionStatus: 'completed', checkpoint: null,
      result: { repository: 'authorized/project', results: [1500, 1499, 1476].map(pullRequest => ({
        pullRequest, outcome: 'DEFERRED', reason: 'response-failed', privateData: 'do-not-render',
      })) } });
    render(() => <OperatorActivityButton enabled />);
    await fireEvent.click(screen.getByRole('button', { name: /operator activity/i }));
    await fireEvent.click(await screen.findByRole('button', { name: 'View activity-1' }));
    for (const number of [1500, 1499, 1476]) {
      const row = (await screen.findByRole('link', { name: `PR #${number}` })).closest('article')!;
      expect(within(row).getByText('Outcome: DEFERRED')).toBeTruthy();
      expect(within(row).getByText('Decision: Not reported')).toBeTruthy();
      expect(within(row).getByText('Reason: response-failed')).toBeTruthy();
      expect(within(row).queryByText(/Content unavailable/)).toBeNull();
    }
    expect(screen.queryByText('do-not-render')).toBeNull();
  });

  it.each(['x'.repeat(1001), 'unsafe\u0000decision'])('REQ-OPERATOR-057: supplied unreadable decision and reason remain unavailable rather than absent', async unsafe => {
    listMock.mockResolvedValue({ items: [active] });
    detailMock.mockResolvedValue({ ...active, executionStatus: 'completed', checkpoint: null,
      result: { repository: 'authorized/project', results: [{ pullRequest: 17,
        outcome: 'DEFERRED', decision: unsafe, reason: unsafe }] } });
    render(() => <OperatorActivityButton enabled />);
    await fireEvent.click(screen.getByRole('button', { name: /operator activity/i }));
    await fireEvent.click(await screen.findByRole('button', { name: 'View activity-1' }));
    expect(await screen.findByText('Decision: Content unavailable (not safely readable)')).toBeTruthy();
    expect(screen.getByText('Reason: Content unavailable (not safely readable)')).toBeTruthy();
    expect(screen.queryByText('Decision: Not reported')).toBeNull();
    expect(document.body.textContent).not.toContain(unsafe);
  });

  it.each([{ results: [] }, { results: [{ pullRequest: 17, headSha: 'a'.repeat(40), decision: 'DO_NOT_MERGE', comment: 'Migration evidence is incomplete', outcome: 'NOT_MERGED' }] }])('REQ-OPERATOR-086 AC4: shows reported repository outcomes without inferring discovery', async ({ results }) => {
    listMock.mockResolvedValue({ items: [active] });
    detailMock.mockResolvedValue({ ...active, executionStatus: 'completed', checkpoint: null,
      result: { repository: 'authorized/project', results, privateData: 'do-not-render' } });
    render(() => <OperatorActivityButton enabled />);
    await fireEvent.click(screen.getByRole('button', { name: /operator activity/i }));
    await fireEvent.click(await screen.findByRole('button', { name: 'View activity-1' }));
    expect(await screen.findByText('Repository: authorized/project')).toBeTruthy();
    if (!results.length) {
      // Empty-outcome copy contract: no claim about discovery or eligibility.
      expect(screen.getByText('No pull request outcomes reported.')).toBeTruthy();
      expect(screen.queryByText('No eligible pull requests discovered.')).toBeNull();
    } else {
      expect(screen.getByText('PR #17')).toBeTruthy();
      expect(screen.getByText('Decision: DO_NOT_MERGE')).toBeTruthy();
      expect(screen.getByText('Outcome: NOT_MERGED')).toBeTruthy();
      expect(screen.getByText('Migration evidence is incomplete')).toBeTruthy();
    }
    expect(screen.queryByText('do-not-render')).toBeNull();
    expect(screen.queryByText(/Result format unavailable/)).toBeNull();
  });
});


describe('REQ-OPERATOR-057: functional Pi login recovery', () => {
  it.each(['openai', 'anthropic', 'xai', 'kimi-coding'])('REQ-OPERATOR-057 AC5: missing %s credentials replace generic attention in run row and detail', async provider => {
    const missing = { ...active, executionStatus: 'unknown' as const, attention: true,
      authFailure: { code: 'PI_LOGIN_REQUIRED' as const, reason: 'missing' as const, provider } };
    listMock.mockResolvedValue({ items: [missing] });
    detailMock.mockResolvedValue({ ...missing, checkpoint: null, result: null, loggingEnabled: false });
    render(() => <OperatorActivityButton enabled />);
    await fireEvent.click(screen.getByRole('button', { name: /operator activity/i }));
    const view = await screen.findByRole('button', { name: 'View activity-1' });
    expect(within(view.closest('article')!).getByText(`Native Pi credentials required for ${provider}`)).toBeTruthy();
    expect(screen.queryByText('Needs attention')).toBeNull();
    await fireEvent.click(view);
    expect(await screen.findByText(`Native Pi credentials required for ${provider}`)).toBeTruthy();
    expect(screen.getByText(piLoginRecoveryCopy)).toBeTruthy();
    expect(screen.getByText('Execution: unknown')).toBeTruthy();
    expect(screen.queryByText('Needs attention')).toBeNull();
  });

  it('shows safe provider recovery with logging OFF while retaining failed execution state', async () => {
    const failed = { ...active, executionStatus: 'failed' as const, cleanupStatus: 'stopped' as const,
      collectionStatus: 'unavailable' as const, attention: true,
      authFailure: { code: 'PI_LOGIN_REQUIRED' as const, reason: 'rejected' as const, provider: 'openai-codex' } };
    listMock.mockResolvedValue({ items: [failed] });
    detailMock.mockResolvedValue({ ...failed, checkpoint: null, result: null, loggingEnabled: false,
      authFailure: failed.authFailure,
      inferenceSelection: { source: 'pi-native', provider: 'openai-codex', model: 'gpt-6.1-sol',
        api: 'openai-codex-responses', reasoningLevel: 'low', reasoningSource: 'installation' } });
    render(() => <OperatorActivityButton enabled />);
    await fireEvent.click(screen.getByRole('button', { name: /operator activity/i }));
    const view = await screen.findByRole('button', { name: 'View activity-1' });
    const row = within(view.closest('article')!);
    // Intentional visible outcome contract in both the run row and detail.
    expect(row.getByText(/Provider authentication rejected/)).toBeTruthy();
    expect(row.getByText(/openai-codex/)).toBeTruthy();
    expect(row.getByText('failed')).toBeTruthy();
    await fireEvent.click(view);
    expect(await screen.findByText(/Provider authentication rejected/)).toBeTruthy();
    // Named recovery-copy contract: actionable advice, not a diagnosis of an expired account.
    const advice = await screen.findByText(piLoginRecoveryCopy);
    expect(advice.textContent).toMatch(/explicit.*retry/i);
    expect(advice.textContent).toMatch(/R2|synchron/i);
    expect(advice.textContent).not.toMatch(/Open your Pi session|(?:token|account|authentication) (?:has |is )(?:definitely )?expired/i);
    expect(screen.getAllByText(/openai-codex/).length).toBeGreaterThan(0);
    expect(screen.getByText(/gpt-6\.1-sol/)).toBeTruthy();
    expect(screen.getByText(/Low/)).toBeTruthy();
    expect(screen.getByText(/override/i)).toBeTruthy();
    expect(screen.getByText('Execution: failed')).toBeTruthy();
    expect(screen.getByText('Cleanup: stopped')).toBeTruthy();
    expect(screen.getByText('Collection: unavailable')).toBeTruthy();
    expect(screen.queryByText(/No pull request outcomes reported|merged successfully/i)).toBeNull();
  });
});
