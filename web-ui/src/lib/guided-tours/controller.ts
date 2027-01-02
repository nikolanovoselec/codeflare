import { createEffect, createMemo, createSignal, untrack, type Accessor } from 'solid-js';
import { getTourProgress, updateTourProgress, type TourProgress, type TourUpdate } from '../../api/guided-tours';
import { tourIds } from '../../../../src/lib/guided-tours';
import { catalogue, type Capabilities, type TourId } from './catalogue';

type TourStatus = 'Not started' | 'In progress' | 'Completed' | 'Dismissed';

export interface GuidedTours {
  ready: Accessor<boolean>;
  error: Accessor<string | undefined>;
  retry: () => void;
  automatic: Accessor<boolean>;
  setAutomatic: (enabled: boolean) => void;
  reset: () => void;
  items: Accessor<Array<{ id: string; name: string; hint: string; status: TourStatus }>>;
  start: (id: string) => void;
  pending: Accessor<string | undefined>;
  cancelPending: () => void;
}

function statusOf(step?: string): TourStatus {
  if (step === 'completed') return 'Completed';
  if (step === 'dismissed') return 'Dismissed';
  return step ? 'In progress' : 'Not started';
}

export function createGuidedTours(owner: Accessor<string | undefined>, caps: Accessor<Capabilities>) {
  const [progress, setProgress] = createSignal<TourProgress>();
  const [error, setError] = createSignal<string>();
  const [queued, setRequest] = createSignal<{ id: TourId; restart?: boolean }>();
  const request = () => queued()?.id;
  const [reload, refresh] = createSignal(0);
  const [generation, invalidate] = createSignal(0);
  const [manual, setManual] = createSignal<TourId>();
  const [operatorOpen, setOperatorOpen] = createSignal(false);
  let queue: TourUpdate[] = [];
  let saving = false;

  // Multiple actions can arrive before Solid publishes the previous write.
  let desired: TourProgress | undefined;
  const publish = (next?: TourProgress) => {
    desired = next;
    setProgress(next);
  };
  const accountId = createMemo(owner);
  createEffect(() => [accountId(), reload()] as const, ([account]) => {
    let stale = false;
    const dispose = () => { stale = true; queue = []; desired = undefined; };
    saving = false;
    setRequest(undefined);
    setManual(undefined);
    setError(undefined);
    publish();
    invalidate(n => n + 1);
    if (account) void getTourProgress().then(value => { if (!stale) publish(value); }, () => {
      if (!stale) setError('Could not load your tours.');
    });
    return dispose;
  });

  // Keep order for rapid Back/Next, discard unsent writes on owner change,
  // and retry only the latest desired state of each slot after a failure.
  async function saveQueue(retrying = false) {
    if (saving || (!retrying && untrack(error))) return;
    const pending = queue;
    saving = true;
    try {
      while (pending === queue && pending.length) {
        const change = pending[0]!;
        await updateTourProgress(change);
        if (pending[0] === change) pending.shift();
      }
    } catch {
      if (pending === queue) setError('Your tour changes haven’t been saved. Retry in Settings.');
    } finally {
      if (pending === queue) saving = false;
    }
  }
  function write(change: TourUpdate) {
    const state = desired;
    if (!state) return;
    if ('reset' in change) {
      queue.length = 0;
      publish({ automatic: true, tours: {} });
    } else if ('automatic' in change) {
      publish({ ...state, automatic: change.automatic });
    } else {
      if (state.tours[change.tour] === change.step) return;
      publish({ ...state, tours: { ...state.tours, [change.tour]: change.step } });
    }
    const index = queue.findIndex(item => ('automatic' in item && 'automatic' in change)
      || ('tour' in item && 'tour' in change && item.tour === change.tour));
    if (index >= 0) queue.splice(index, 1);
    queue.push(change);
    void saveQueue();
  }
  const eligible = (id: TourId) => catalogue[id].when?.(caps()) ?? true;
  const items = createMemo(() => tourIds.filter(id => !catalogue[id].contextual && eligible(id)).map(id => ({
    id, name: catalogue[id].name, hint: catalogue[id].hint, status: statusOf(progress()?.tours[id]),
  })));
  const automatic = () => progress()?.automatic ?? false;
  const pending = () => { const id = request(); return id && catalogue[id].name; };
  const cancelPending = () => setRequest(undefined);
  const controls: GuidedTours = {
    ready: () => !!progress(), error, automatic, items, pending, cancelPending,
    retry: () => {
      if (!progress()) refresh(n => n + 1);
      else { setError(undefined); void saveQueue(true); }
    },
    setAutomatic: enabled => {
      if (!enabled) setManual(undefined);
      write({ automatic: enabled });
    },
    reset: () => {
      cancelPending(); setManual(undefined); invalidate(n => n + 1); write({ reset: true });
    },
    start: id => {
      const tour = tourIds.find(key => key === id && eligible(key));
      if (tour && progress()) setRequest({ id: tour });
    },
  };
  return {
    ...controls, generation, caps, request, manual, eligible, operatorOpen, setOperatorOpen,
    restart: (id: TourId) => { if (eligible(id) && progress()) setRequest({ id, restart: true }); },
    restarting: (id: TourId) => request() === id && queued()?.restart,
    saved: (id: TourId) => progress()?.tours[id],
    allowed: (id: TourId) => eligible(id) && (manual() === id || request() === id || (!request() && automatic() && !catalogue[id].contextual)),
    enter: (id: TourId, step: string) => {
      setManual(id); cancelPending(); write({ tour: id, step });
    },
    leave: () => setManual(undefined),
    save: (tour: TourId, step: string) => write({ tour, step }),
  };
}
