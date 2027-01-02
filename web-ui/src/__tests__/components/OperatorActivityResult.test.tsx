import { cleanup, fireEvent, render, screen, within } from '@solidjs/testing-library';
import { afterEach, describe, expect, it, vi } from 'vitest';
import OperatorActivityButton from '../../components/OperatorActivityButton';
import OperatorActivityResult from '../../components/OperatorActivityResult';
import { readingOrder } from './operator-run-view';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const repository = 'acme/widget';
const headSha = 'a'.repeat(40);
const merged = { pullRequest: 10, headSha, outcome: 'MERGED', decision: 'MERGE', comment: 'Compatible with the current configuration.' };
const held = { pullRequest: 11, headSha, outcome: 'NOT_MERGED', decision: 'DO_NOT_MERGE', comment: 'Requires a database migration.' };
const deferred = { pullRequest: 12, headSha, outcome: 'DEFERRED', reason: 'response-failed', privateData: 'PRIVATE_FAILURE' };
const codes = /DO_NOT_MERGE|NOT_MERGED|EXECUTION_FAILED|response-failed|decision-failed|preflight-failed|claim-lost|already-reviewed|PRIVATE_FAILURE/;

function item(number: number) {
  const link = screen.getByRole('link', { name: `PR #${number}` });
  expect(link).toHaveAttribute('href', `https://github.com/${repository}/pull/${number}`);
  expect(link).toBeVisible();
  return link.closest('article')!;
}

describe('REQ-OPERATOR-057/086/212: reported impact before assessment detail', () => {
  it('keeps attention and the failed final assessment visible on a collected report without counts', async () => {
    const run = { activityId: 'mixed', operatorId: 'dispatcher', executionStatus: 'completed', cleanupStatus: 'unknown',
      collectionStatus: 'consumed', attention: true, sessionId: null, source: null, updatedAt: Date.now() };
    const result = { repository, results: [held, deferred] };
    const unexpected: string[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      if ((init.method ?? 'GET') === 'GET' && init.credentials === 'same-origin') {
        if (url === '/api/operator-activities?limit=5') return Response.json({ items: [run], nextCursor: null,
          workingCount: 0, unreadCount: 0, latestSequence: 1 });
        if (url === '/api/operator-activities/mixed/result') return Response.json({ ...run, checkpoint: null, result });
        if (url === `${location.origin}/api/operator-activities/notifications/counts` && init.cache === 'no-store' && !init.body) {
          return Response.json({ runs: 1, updates: 0, changes: 0 });
        }
      }
      unexpected.push(`${init.method} ${url}`);
      return new Response(null, { status: 404 });
    });
    render(() => <OperatorActivityButton enabled />);
    await fireEvent.click(screen.getByRole('button', { name: /operator activity/i }));
    expect(await screen.findByText('Needs attention')).toBeVisible();
    expect(screen.getByRole('article')).not.toHaveTextContent(/0 merged|0 failed/);
    await fireEvent.click(screen.getByRole('button', { name: 'View mixed' }));
    await screen.findByRole('link', { name: 'PR #12' });
    const view = screen.getByRole('tabpanel', { name: 'Runs' });
    expect(view).toHaveTextContent(/Collection: consumed/i);
    expect(screen.getByText('Needs attention')).toBeVisible();
    expect(readingOrder(view)).toMatch(/partial success.*PR #12.*PR #11/i);
    expect(readingOrder(item(11))).toMatch(/not merged|left open/i);
    expect(item(11)).toHaveTextContent(/do not merge|against merg|not to merge/i);
    expect(item(12)).toHaveTextContent(/not reported|no decision/i);
    expect(readingOrder(item(12))).toMatch(/(?:response|assessment|review).*(?:fail|unavailable)|could not.*(?:response|assess|review)/i);
    expect(view).not.toHaveTextContent(codes);
    expect(unexpected).toEqual([]);
  });

  it('moves late exceptions ahead of routine outcomes, keeping each reason, link and optional assessment on its own PR', async () => {
    const assessment = `The migration requires downtime.\n${'Preflight notes. '.repeat(80)}Check the rollback procedure.`;
    const failed = { ...merged, pullRequest: 13, outcome: 'EXECUTION_FAILED', comment: 'The change was approved.' };
    const result = { repository, results: [merged, { ...held, comment: assessment, commentId: 321 }, deferred, failed] };
    const { container } = render(() => <OperatorActivityResult result={result} />);
    const text = readingOrder(container);
    for (const exception of [12, 13]) {
      expect(text.indexOf(`PR #${exception}`)).toBeLessThan(text.indexOf('PR #10'));
      expect(text.indexOf(`PR #${exception}`)).toBeLessThan(text.indexOf('PR #11'));
    }
    expect(screen.getAllByRole('article')).toHaveLength(4);
    expect(readingOrder(item(13))).toMatch(/failed|could not|couldn.t/i);
    expect(readingOrder(item(13))).not.toMatch(/\bmerged\b|response failed|The change was approved/i);
    expect(readingOrder(item(10))).toMatch(/\bmerged\b/i);
    expect(readingOrder(item(10))).not.toMatch(/failed|not merged/i);
    const hold = item(11);
    expect(readingOrder(hold).match(/migration requires downtime/gi)).toHaveLength(1);
    expect(readingOrder(hold)).not.toContain('Check the rollback procedure.');
    const posted = within(hold).getByRole('link', { name: /posted assessment/i });
    expect(posted).toHaveAttribute('href', `https://github.com/${repository}/pull/11#issuecomment-321`);
    expect(posted).toHaveAttribute('rel', expect.stringContaining('noopener'));
    await fireEvent.click(within(hold).getByText(/full assessment/i));
    expect(hold.textContent).toContain(assessment);
    expect(readingOrder(hold)).toContain('Check the rollback procedure.');
    expect(container).not.toHaveTextContent(codes);
  });

  it.each([
    ['response-failed', /response|model|assessment|review/i, /fail|unavailable|could not|couldn.t/i],
    ['decision-failed', /decision|verdict/i, /invalid|fail|unusable|no valid|could not|couldn.t/i],
    ['preflight-failed', /check|preparation|prerequisite|preflight/i, /fail|not pass|could not|couldn.t/i],
    ['claim-lost', /claim|ownership|reservation|another run/i, /lost|expired|no longer|another run/i],
    ['already-reviewed', /already|previously/i, /review|assess/i],
  ] as const)('explains %s once without inventing a judgment or exposing wire labels', (reason, subject, explanation) => {
    render(() => <OperatorActivityResult result={{ repository, results: [{ ...deferred, reason }] }} />);
    const row = item(12);
    const text = readingOrder(row);
    expect(text).toMatch(subject);
    expect(text).toMatch(explanation);
    expect(text).not.toMatch(/do not merge|approved|merge authorized/i);
    expect(row).not.toHaveTextContent(codes);
    expect(text.match(/\b(?:reason|why):/gi)?.length ?? 0).toBeLessThanOrEqual(1);
    expect(within(row).queryByText(/full assessment/i)).toBeNull();
  });

  it('uses a bounded fallback for an unfamiliar code, not a guessed cause or an opaque link', () => {
    render(() => <OperatorActivityResult result={{ repository, results: [{ ...deferred, reason: 'future-private-reason',
      url: 'https://other.invalid/private', commentId: -1 }] }} />);
    const row = item(12);
    expect(readingOrder(row)).toMatch(/reason.*unrecognized.*diagnostics/i);
    expect(readingOrder(row)).not.toMatch(/unknown reason/i);
    expect(row).not.toHaveTextContent(/future-private-reason|PRIVATE_FAILURE|credential|provider|other.invalid/i);
    expect(within(row).getAllByRole('link')).toHaveLength(1);
  });

  it('keeps the actionable Review finding ahead of clear lanes and states incomplete coverage once', () => {
    const result = { status: 'incomplete', history: { clear: false }, originalReports: [
      { lane: 'Documentation', complete: true, findings: [] },
      { lane: 'Security', complete: false, omissions: ['Missing redirect tests'], findings: [{ message: 'Unsafe redirect' }] },
    ], presentation: { check: { conclusion: 'failure', summary: 'Redirect escapes the approved host' } } };
    const { container } = render(() => <OperatorActivityResult result={result} />);
    const text = readingOrder(container);
    expect(text).toMatch(/Redirect escapes.*Unsafe redirect.*Documentation/i);
    expect(text).toContain('Missing redirect tests');
    expect(text.match(/\bincomplete\b/gi)).toHaveLength(1);
  });
});
