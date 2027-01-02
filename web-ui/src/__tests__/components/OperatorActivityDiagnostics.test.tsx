import { cleanup, fireEvent, render, screen, waitFor, within } from '@solidjs/testing-library';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DiagnosticHistory, DiagnosticSummary } from '../../api/operator-diagnostics-wire';
import type { OperatorActivitySummary } from '../../api/operator-activities';
import OperatorActivityButton from '../../components/OperatorActivityButton';
import { expandTechnicalDetails, readingOrder } from './operator-run-view';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const id = 'private-run-57';
const base = `/api/operator-activities/${id}/diagnostics/v2`;
const snapshot = {
  version: 2, activityId: id, capturedAt: Date.parse('2026-11-10T13:05:06Z'), consistency: 'stable-binding',
  binding: { generation: 1, artifactDigest: 'a'.repeat(64), inputDigest: 'b'.repeat(64) },
  highWater: { events: 0, operations: 0 }, health: { status: 'available', sdkImport: 'host-persisted', gaps: [] },
  retention: { epoch: 0, firstSequence: null, lastSequence: null, routineLimit: 1536, failureLimit: 64,
    terminalLimit: 64, evictedRoutine: 0, droppedFailure: 0, droppedTerminal: 0, oversized: 0, rejected: 0 },
} satisfies Omit<DiagnosticHistory, 'records' | 'sourceOrder' | 'pageStatus' | 'retainedStatus' | 'nextCursor'>;
const finished: DiagnosticSummary['diagnosis'] = { executionStatus: 'completed', collection: 'collected',
  state: 'no-failure-observed', code: 'none', nextCheck: 'none', lastConfirmedId: null, failedId: null, unresolvedCount: 0 };
const failure: DiagnosticSummary['diagnosis'] = { executionStatus: 'failed', collection: 'unconfirmed',
  state: 'observed-failure', code: 'settlement-failed', settlement: 'model_error', nextCheck: 'inspect-failure',
  lastConfirmedId: null, failedId: null, unresolvedCount: 0 };
const impact = { assessed: 2, merged: 1, notMerged: 0, deferred: 1, unknown: 0 };
const runs = () => screen.getByRole('tabpanel', { name: 'Runs' });
const diagnosis = () => screen.getByRole('region', { name: /activity diagnostics/i });
const nextAction = /\bnext(?: step| action| check)?:/gi;
const replay = /replay|restart|run again|retry (?:run|activity)|collect result|resume work/i;

// Exercise the real strict browser wire schemas. A diagnostic read must not need
// the result body, a mutation, or another owner's cached diagnosis.
async function open(diagnostic: DiagnosticSummary['diagnosis'], metadata: Partial<OperatorActivitySummary> = {},
  evidence: Partial<DiagnosticSummary> = {}, records: DiagnosticHistory['records'] = []) {
  const run: OperatorActivitySummary = { activityId: id, operatorId: 'dispatcher', operatorName: 'Upgrade review',
    executionStatus: diagnostic.executionStatus ?? 'unknown', cleanupStatus: 'unknown',
    collectionStatus: diagnostic.collection === 'collected' ? 'consumed' : 'unavailable',
    attention: diagnostic.executionStatus === 'failed', sessionId: null, source: null, updatedAt: snapshot.capturedAt, ...metadata };
  const summary: DiagnosticSummary = { ...snapshot, capture: 'enabled', fence: null, capabilities: [],
    sdkBinding: { status: 'unavailable' }, diagnosis: diagnostic,
    provenance: { hostRevision: null, sdkBaseRuntime: null, sdkBaseAgents: null, patchSetDigest: null }, ...evidence };
  const history: DiagnosticHistory = { ...snapshot, highWater: summary.highWater, retention: summary.retention,
    health: summary.health, pageStatus: 'complete', retainedStatus: 'complete', nextCursor: null,
    sourceOrder: 'diagnostic-sequence-then-operation-storage-key', records };
  const state = { summary, history, status: 200, historyStatus: 200, unexpected: [] as string[] };
  vi.stubGlobal('fetch', async (input: string, init: RequestInit) => {
    const url = new URL(input, location.origin);
    const path = url.pathname + url.search;
    if ((init.method ?? 'GET') === 'GET' && init.credentials === 'same-origin' && !init.body) {
      if (path === '/api/operator-activities?limit=5') return Response.json({ items: [run], workingCount: 0,
        unreadCount: 0, latestSequence: 1, nextCursor: null });
      if (init.cache === 'no-store' && path === '/api/operator-activities/notifications/counts') {
        return Response.json({ runs: run.attention ? 1 : 0, updates: 0, changes: 0 });
      }
      if (init.cache === 'no-store' && (path === base || path === `${base}/history`)) {
        const status = path === base ? state.status : state.historyStatus;
        return status === 200 ? Response.json(path === base ? state.summary : state.history)
          : Response.json({ error: 'PRIVATE_DIAGNOSTIC_ERROR' }, { status });
      }
    }
    state.unexpected.push(`${init.method} ${path}`);
    return new Response(null, { status: 405 });
  });
  render(() => <OperatorActivityButton enabled />);
  await fireEvent.click(screen.getByRole('button', { name: 'Operator activity' }));
  await fireEvent.click(await screen.findByRole('button', { name: `Diagnostics for ${id}` }));
  await waitFor(() => expect(diagnosis()).toHaveAttribute('aria-busy', 'false'));
  expect(within(diagnosis()).queryByRole('alert')).toBeNull();
  expect(within(runs()).queryByRole('button', { name: replay })).toBeNull();
  expect(state.unexpected).toEqual([]);
  return state;
}

describe('REQ-OPERATOR-084/108/231: outcome, impact and one safe check', () => {
  it('keeps keyboard focus on the disclosure and labels technical evidence for the current run', async () => {
    const state = await open(finished);
    const toggle = await expandTechnicalDetails(diagnosis());
    const evidence = within(diagnosis()).getByRole('region', { name: 'Technical details' });
    expect(toggle).toHaveAttribute('aria-controls', evidence.id);
    expect(evidence).toHaveTextContent(id);
    expect(toggle).toHaveFocus();
    await fireEvent.click(toggle);
    expect(toggle).toHaveFocus();
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).not.toHaveAttribute('aria-controls');
    expect(evidence).not.toBeInTheDocument();
    expect(state.unexpected).toEqual([]);
  });

  it('keeps the mixed outcome first when a collected report contains a failed assessment', async () => {
    await open({ ...failure, executionStatus: 'completed', collection: 'collected' }, { resultSummary: impact, attention: true });
    const text = readingOrder(runs());
    expect(text).toMatch(/partial success.*1 merged.*1 deferred.*(?:assessment|model|review).*fail/i);
    expect(text).not.toMatch(/run failed|all (?:succeeded|clear)|model_error|settlement-failed|execution in this snapshot/i);
    expect(text.match(nextAction)).toHaveLength(1);
    expect(text).not.toMatch(/check individual assessment outcomes separately/i);
  });

  it.each([['source-transport', 'could not be reached'], ['source-incomplete', 'incomplete'], ['source-secret', 'sensitive data']] as const)(
    'REQ-OPERATOR-084: E-320 distinguishes a refused source read (%s) from a failed run even without optional logging', async (publicCode, reason) => {
      const cause = { service: 'github', publicCode, transportStatus: 422, operationId: `o-1-${'a'.repeat(64)}`,
        timestamp: snapshot.capturedAt - 100, durationMs: 84 } as const;
      await open({ ...finished, state: 'observed-failure', code: 'tool-failed', publicCode, transportStatus: 422,
        firstFailure: { boundary: 'effect', generation: 1, code: 'tool-failed', disposition: 'continued',
          correlation: { logicalOrdinal: 5, requestDigest: 'b'.repeat(64) }, cause }, failedId: cause.operationId }, {}, { capture: 'disabled' });
      const text = readingOrder(diagnosis());
      expect(text).toContain('GitHub');
      expect(text).toContain(reason);
      expect(text).toMatch(/Finished.*work continued/i);
      expect(text).not.toMatch(/run failed|source-|tool-failed|retry run/i);
      await expandTechnicalDetails(diagnosis());
      expect(readingOrder(diagnosis())).toContain('84 ms');
      expect(readingOrder(diagnosis())).toContain('operation 5');
    });

  it('explains a reported tool failure separately from the completed run and distinguishes measured from untimed collection', async () => {
    const childFailure = { status: 422, reason: 'result-serialization' as const, durationMs: 43 };
    await open({ ...finished, state: 'observed-failure', code: 'tool-failed', childFailure, transportStatus: 422,
      firstFailure: { boundary: 'tool', code: 'tool-failed', generation: 1, transportStatus: 422, childFailure,
        disposition: 'continued', correlation: { taskId: 7 } }, cleanup: 'unconfirmed',
      stages: [null, 0].map((durationMs, index) => ({ name: 'collection', durationMs, outcome: 'completed',
        id: `e-${index + 1}`, correlation: {}, causeId: null })) });
    const text = readingOrder(diagnosis());
    expect(text).toMatch(/finished.*continued.*operator reported.*encode.*result/i);
    expect(text).not.toMatch(/run failed|vendor rejected|no concrete cause|unknown reason/i);
    await expandTechnicalDetails(diagnosis());
    const evidence = readingOrder(diagnosis());
    expect(evidence).toMatch(/HTTP 422.*43 ms/);
    expect(evidence).toMatch(/duration not recorded.*0 ms/);
    expect(evidence).not.toMatch(/duration unknown|cleanup: unknown/i);
  });

  it('explains the limits of an older tool status without attributing it to a provider', async () => {
    await open({ ...finished, state: 'observed-failure', code: 'tool-failed', transportStatus: 422,
      firstFailure: { boundary: 'tool', generation: 1, code: 'tool-failed', disposition: 'continued',
        transportStatus: 422, correlation: { taskId: 7 } } });
    const text = readingOrder(diagnosis());
    expect(text).toMatch(/continued.*tool.*HTTP 422.*handler.*encod/i);
    expect(text).not.toMatch(/GitHub refused|run failed|no concrete cause|recovered/i);
  });

  it('does not turn a recovered attempt into a failed run or a recovery task', async () => {
    await open({ ...finished, state: 'recovered-failure', code: 'provider-failed', settlement: 'answered',
      firstFailure: { boundary: 'model', generation: 1, code: 'provider-failed', disposition: 'recovered',
        correlation: { hostAttemptIndex: 3 } } });
    const text = readingOrder(runs());
    expect(text).toMatch(/finished.*(?:earlier|previous|attempt).*recover/i);
    expect(text).not.toMatch(/run failed|3 failures|needs attention|provider-failed|run outcome is not established/i);
    expect(text).not.toMatch(nextAction);
  });

  it('does not count the attempt index as failures or call later progress recovery', async () => {
    await open({ ...failure, executionStatus: 'running', settlement: 'pending', code: 'tool-json-invalid',
      nextCheck: 'inspect-pending-handoff', firstFailure: { boundary: 'tool', generation: 1, code: 'tool-json-invalid',
        previousSuccess: { boundary: 'effect' }, correlation: { hostAttemptIndex: 6 }, disposition: 'continued' } });
    const text = readingOrder(runs());
    expect(text).toMatch(/in progress.*(?:attempt|earlier).*continu/i);
    expect(text).not.toMatch(/6 (?:failed|failures)|run failed|has recovered|successfully recovered|tool-json-invalid/i);
    expect(text.match(nextAction)).toHaveLength(1);
    expect(text).toMatch(/pending|wait|check.*(?:progress|handoff)/i);
  });

  it('separates a permission check timeout from a provider failure and discloses stages, identity and export together', async () => {
    vi.stubGlobal('innerWidth', 390);
    const stages: NonNullable<DiagnosticSummary['diagnosis']['stages']> = [
      { name: 'settings-read', durationMs: 16, outcome: 'completed', id: 'e-8', correlation: {}, causeId: null },
      { name: 'settings-parse', durationMs: 2, outcome: 'completed', id: 'e-9', correlation: {}, causeId: null },
      { name: 'settings-final-guard', durationMs: 500, elapsedMs: 518, outcome: 'failed', id: 'e-10',
        correlation: {}, causeId: null, reason: 'local-timeout' },
    ];
    const records: DiagnosticHistory['records'] = stages.map(({ id, outcome, name, durationMs, reason, elapsedMs }, index) => ({
      kind: 'event', id, sequence: 8 + index, generation: 1, timestamp: snapshot.capturedAt - 1000 + index,
      owner: 'host', boundary: 'admission', outcome, code: reason ? 'authority-denied' : 'none',
      evidence: 'observed', origin: 'state-transition', correlation: {}, step: { name, durationMs: durationMs ?? undefined, reason, elapsedMs },
      source: { package: 'codeflare', boundary: 'admission', baseVersion: null, patchSetDigest: null, status: 'unavailable', frames: [] },
    }));
    await open({ ...failure, settlement: 'not-requested', code: 'authority-denied', failedId: 'e-10', lastConfirmedId: 'e-9', stages,
      firstFailure: { id: 'e-10', generation: 1, boundary: 'admission', code: 'authority-denied', correlation: {},
        previousSuccess: { id: 'e-9', boundary: 'admission' }, step: { name: 'settings-final-guard', reason: 'local-timeout', durationMs: 500, elapsedMs: 518 } } },
    {}, { highWater: { events: 10, operations: 0 }, retention: { ...snapshot.retention, firstSequence: 8, lastSequence: 10, evictedRoutine: 7 },
      health: { status: 'loss', sdkImport: 'host-persisted', gaps: ['routine-evicted'] } }, records);
    const initial = readingOrder(runs());
    expect(initial).toMatch(/failed.*(?:permission|authoriz|access).*(?:timed out|took too long|timeout)/i);
    expect(initial).not.toMatch(/provider failed|authority-denied|settings-final-guard|private-run-57|e-10|518 ms|export metadata/i);
    expect(initial.match(nextAction)).toHaveLength(1);
    expect(initial.match(/technical details/gi)).toHaveLength(1);
    expect(within(runs()).queryByRole('button', { name: /export metadata/i })).toBeNull();
    const toggle = await expandTechnicalDetails(runs());
    const sequence = within(runs()).getByRole('list', { name: /stages/i });
    expect(sequence).toBeVisible();
    const steps = within(sequence).getAllByRole('listitem');
    expect(steps).toHaveLength(3);
    expect(steps[0]).toHaveTextContent(/read.*16 ms/i);
    expect(steps[1]).toHaveTextContent(/pars.*2 ms/i);
    expect(steps[2]).toHaveTextContent(/500 ms.*518 ms/i);
    expect(steps[2]).toHaveTextContent(/aggregate|total|elapsed/i);
    expect(readingOrder(runs())).toContain(id);
    expect(readingOrder(runs())).toContain('e-10');
    expect(readingOrder(runs())).toMatch(/evicted.*7|7 .*evicted/i);
    expect(within(runs()).getByRole('button', { name: /export metadata/i })).toBeEnabled();
    await fireEvent.click(toggle);
    expect(readingOrder(runs())).not.toMatch(/private-run-57|e-10|518 ms|export metadata/i);
    expect(toggle).toHaveFocus();
  });

  it('prioritizes uncertain writes over an earlier attempt and gives one non-replay instruction', async () => {
    const operation = `o-1-${'f'.repeat(64)}`;
    await open({ ...failure, executionStatus: 'unknown', code: 'effect-unknown', settlement: 'unconfirmed', unresolvedCount: 1,
      unresolvedEffects: [{ id: operation, operationKind: 'source-mutation', correlation: { logicalOrdinal: 12 } }],
      firstFailure: { generation: 1, boundary: 'model', code: 'provider-failed', disposition: 'unrelated', correlation: {} } },
    { attention: true }, { fence: { boundary: 'effect', code: 'effect-unknown', generation: 1, timestamp: snapshot.capturedAt, uncertain: true } });
    const text = readingOrder(runs());
    expect(text).toMatch(/blocked.*(?:1|one) (?:unconfirmed |uncertain |unresolved )?(?:write|change|update|operation)/i);
    expect(text).toMatch(/uncertain|unconfirmed|unknown|not confirmed|unresolved/i);
    expect(text.match(nextAction)).toHaveLength(1);
    expect(text).toMatch(/(?:check|verify|reconcile|inspect).*(?:write|change|operation|repository|effect)/i);
    expect(text.match(/(?:do not|don.t|never) (?:replay|repeat|retry|rerun|run again)/gi)).toHaveLength(1);
    expect(text).not.toContain(operation);
    expect(text).not.toMatch(/no changes|nothing was written|try again|start another|provider-failed|effect-unknown/i);
  });

  it('does not call unavailable evidence a failure or erase a verified finished result when logging was off', async () => {
    await open({ ...finished, state: 'evidence-incomplete', nextCheck: 'inspect-retention-gap' },
      { resultSummary: { ...impact, assessed: 1, deferred: 0 } },
      { capture: 'disabled', health: { status: 'unavailable', sdkImport: 'unavailable', gaps: ['logging-disabled'] } });
    const text = readingOrder(runs());
    expect(text).toMatch(/finished.*1 merged/i);
    expect(text.match(/logging (?:was |is )?(?:off|disabled)|not captured/gi)).toHaveLength(1);
    expect(text).not.toMatch(/run failed|0 failures|no failures|outcome is unconfirmed|logs (?:are|were) lost/i);
  });
});

describe('REQ-OPERATOR-033/083/217: refreshing the visible diagnosis', () => {
  const refresh = () => fireEvent.click(screen.getByRole('button', { name: /refresh (?:runs|diagnostics)/i }));

  it('keeps the previous verified diagnosis and its time on 503, then replaces it by explicit passive refresh', async () => {
    const state = await open({ ...failure, code: 'capacity-exhausted' });
    expect(readingOrder(runs())).toMatch(/capacity/i);
    state.status = 503;
    await refresh();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/refresh|update/i);
    expect(readingOrder(runs())).toMatch(/stale|last (?:verified|successful|known)|out of date/i);
    expect(readingOrder(runs())).toMatch(/capacity/i);
    const captured = new Date(snapshot.capturedAt).toISOString();
    expect(runs().querySelector(`time[datetime="${captured}"]`)).toBeVisible();
    expect(runs()).not.toHaveTextContent('PRIVATE_DIAGNOSTIC_ERROR');
    state.status = 200;
    state.summary = { ...state.summary, capturedAt: snapshot.capturedAt + 90_000, diagnosis: { ...failure, code: 'deadline-expired' } };
    await refresh();
    await waitFor(() => expect(readingOrder(runs())).toMatch(/deadline|time limit/i));
    expect(readingOrder(runs())).not.toMatch(/capacity|stale|refresh failed/i);
    expect(state.unexpected).toEqual([]);
  });

  it.each([401, 403, 404, 409])('removes all retained evidence on a %i history read, including the newly fetched summary', async status => {
    const state = await open({ ...failure, code: 'capacity-exhausted' });
    expect(readingOrder(runs())).toMatch(/capacity/i);
    state.summary = { ...state.summary, diagnosis: { ...failure, code: 'deadline-expired' } };
    state.historyStatus = status;
    await refresh();
    expect(await screen.findByRole('alert')).toHaveTextContent(/access|permission|unavailable|changed|expired|not available/i);
    expect(runs()).not.toHaveTextContent(/capacity|deadline|PRIVATE_DIAGNOSTIC_ERROR/i);
    expect(within(runs()).queryByRole('button', { name: /export metadata/i })).toBeNull();
    expect(state.unexpected).toEqual([]);
  });
});
