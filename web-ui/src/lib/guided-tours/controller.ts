import { batch, createEffect, createMemo, createSignal, on, onCleanup, type Accessor } from 'solid-js';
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
  const [request, setRequest] = createSignal<TourId>();
  const [reload, refresh] = createSignal(0);
  const [generation, invalidate] = createSignal(0);
  const [manual, setManual] = createSignal<TourId>();
  let queue: TourUpdate[] = [];
  let saving = false;

  createEffect(on([owner, reload], ([account]) => {
    let stale = false;
    onCleanup(() => { stale = true; queue = []; });
    saving = false;
    setRequest(undefined);
    setManual(undefined);
    setError(undefined);
    setProgress(undefined);
    invalidate(n => n + 1);
    if (!account) return;
    void getTourProgress().then(value => { if (!stale) setProgress(value); }, () => {
      if (!stale) setError('Could not load your tours.');
    });
  }));

  // Keep order for rapid Back/Next, discard unsent writes on owner change,
  // and retry only the latest desired state of each slot after a failure.
  async function flush() {
    if (saving || error()) return;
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
    const state = progress();
    if (!state) return;
    if ('reset' in change) {
      queue.length = 0;
      setProgress({ automatic: true, tours: {} });
    } else if ('automatic' in change) {
      setProgress({ ...state, automatic: change.automatic });
    } else {
      if (state.tours[change.tour] === change.step) return;
      setProgress({ ...state, tours: { ...state.tours, [change.tour]: change.step } });
    }
    const index = queue.findIndex(item => ('automatic' in item && 'automatic' in change)
      || ('tour' in item && 'tour' in change && item.tour === change.tour));
    if (index >= 0) queue.splice(index, 1);
    queue.push(change);
    void flush();
  }
  const eligible = (id: TourId) => catalogue[id].when?.(caps()) ?? true;
  const items = createMemo(() => tourIds.filter(eligible).map(id => ({
    id, name: catalogue[id].name, hint: catalogue[id].hint, status: statusOf(progress()?.tours[id]),
  })));
  const automatic = () => progress()?.automatic ?? false;
  const pending = () => { const id = request(); return id && catalogue[id].name; };
  const cancelPending = () => setRequest(undefined);
  const controls: GuidedTours = {
    ready: () => !!progress(), error, automatic, items, pending, cancelPending,
    retry: () => {
      if (!progress()) refresh(n => n + 1);
      else { setError(undefined); void flush(); }
    },
    setAutomatic: enabled => batch(() => {
      if (!enabled) setManual(undefined);
      write({ automatic: enabled });
    }),
    reset: () => batch(() => {
      cancelPending(); setManual(undefined); invalidate(n => n + 1); write({ reset: true });
    }),
    start: id => {
      const tour = tourIds.find(key => key === id && eligible(key));
      if (tour && progress()) setRequest(tour);
    },
  };
  return {
    ...controls, generation, caps, request, manual, eligible,
    saved: (id: TourId) => progress()?.tours[id],
    allowed: (id: TourId) => eligible(id) && (manual() === id || request() === id || (!request() && automatic())),
    enter: (id: TourId, step: string) => batch(() => {
      setManual(id); cancelPending(); write({ tour: id, step });
    }),
    leave: () => setManual(undefined),
    save: (tour: TourId, step: string) => write({ tour, step }),
  };
}
