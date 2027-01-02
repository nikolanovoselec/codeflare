import { afterEach, describe, expect, it, vi } from 'vitest';
import { getTourProgress, updateTourProgress, type TourProgress, type TourUpdate } from '../../api/guided-tours';

const endpoint = '/api/preferences/tours';
describe('guided tour client', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('reads authenticated progress and rejects malformed responses', async () => {
    const progress: TourProgress = { automatic: false, tours: { dashboard: 'create-session' } };
    const fetch = vi.fn().mockResolvedValueOnce(Response.json(progress));
    vi.stubGlobal('fetch', fetch);
    expect(await getTourProgress()).toEqual(progress);
    expect(fetch).toHaveBeenCalledWith(endpoint, expect.objectContaining({ credentials: 'include', redirect: 'manual' }));
    for (const tours of [{ unknown: 'completed' }, { code: 'Bad step' }, { code: 1 }]) {
      fetch.mockResolvedValueOnce(Response.json({ automatic: true, tours }));
      await expect(getTourProgress()).rejects.toThrow();
    }
  });

  it('accepts Operator progress alongside workspace tours and rejects unrelated Operator slots', async () => {
    const progress = { automatic: false, tours: { dashboard: 'completed', 'operator-review': 'approve',
      'operator-installed': 'dismissed', 'operator-diagnostics': 'completed' } };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json(progress))
      .mockResolvedValueOnce(Response.json({ automatic: false, tours: { 'operator-private-item': 'approve' } })));
    await expect(getTourProgress()).resolves.toEqual(progress);
    await expect(getTourProgress()).rejects.toThrow();
  });

  it('patches one command at a time and propagates failures', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const changes: TourUpdate[] = [{ automatic: false }, { tour: 'github', step: 'dismissed' }, { reset: true }];
    for (const change of changes) {
      fetch.mockResolvedValueOnce(new Response(null, { status: 204 }));
      await expect(updateTourProgress(change)).resolves.toBeUndefined();
      expect(fetch).toHaveBeenLastCalledWith(endpoint, expect.objectContaining({
        method: 'PATCH', body: JSON.stringify(change), credentials: 'include',
        headers: expect.objectContaining({ 'X-Requested-With': 'XMLHttpRequest', 'Content-Type': 'application/json' }),
      }));
    }
    fetch.mockResolvedValueOnce(Response.json({ error: 'Denied' }, { status: 403 }));
    await expect(updateTourProgress({ reset: true })).rejects.toMatchObject({ status: 403 });
  });
});
