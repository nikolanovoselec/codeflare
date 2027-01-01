import { cleanup, fireEvent, render, screen, within } from '@solidjs/testing-library';
import { afterEach, expect, it, vi } from 'vitest';
import OperatorActivityButton from '../../components/OperatorActivityButton';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('REQ-OPERATOR-057/212: keeps attention and the failed final assessment visible on a collected report without counts', async () => {
  const run = { activityId: 'mixed', operatorId: 'dispatcher', executionStatus: 'completed', cleanupStatus: 'unknown',
    collectionStatus: 'consumed', attention: true, sessionId: null, source: null, updatedAt: Date.now() };
  const result = { repository: 'acme/widget', results: [
    { pullRequest: 11, outcome: 'NOT_MERGED', decision: 'DO_NOT_MERGE' },
    { pullRequest: 12, outcome: 'DEFERRED', reason: 'response-failed', privateData: 'PRIVATE_FAILURE' },
  ] };
  vi.stubGlobal('fetch', async (url: string) => {
    if (url === '/api/operator-activities?limit=5') return Response.json({ items: [run], nextCursor: null,
      workingCount: 0, unreadCount: 0, latestSequence: 1 });
    if (url === '/api/operator-activities/mixed/result') return Response.json({ ...run, checkpoint: null, result });
    return new Response(null, { status: 404 });
  });
  render(() => <OperatorActivityButton enabled />);
  await fireEvent.click(screen.getByRole('button', { name: /operator activity/i }));
  expect(await screen.findByText('Needs attention')).toBeVisible();
  await fireEvent.click(screen.getByRole('button', { name: 'View mixed' }));
  expect(await screen.findByText('Collection: consumed')).toBeVisible();
  expect(screen.getByText('Needs attention')).toBeVisible();
  expect(screen.getByText('Decision: DO_NOT_MERGE')).toBeVisible();
  const failed = within(screen.getByRole('link', { name: 'PR #12' }).closest('article')!);
  expect(failed.getByText('Decision: Not reported')).toBeVisible();
  expect(failed.getByText('Reason: response-failed')).toBeVisible();
  expect(document.body.textContent).not.toContain('PRIVATE_FAILURE');
});
