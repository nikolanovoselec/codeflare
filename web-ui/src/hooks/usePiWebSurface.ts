import { createSignal, onCleanup, onFlush, onSettled } from 'solid-js';
import { getPiWebStatus, requestPiWebSwitch, type PiWebStatus } from '../api/pi-web';
import { ApiError } from '../api/fetch-helper';
import type { PiSurface } from '../types';

const SETTLED_POLL_MS = 30_000;
const isHidden = () => document.visibilityState === 'hidden';

export function isPiWebSwitchPending(status?: PiWebStatus): boolean {
  return status?.phase === 'waiting' || status?.phase === 'stopping' || status?.phase === 'releasing' || status?.phase === 'opening';
}

/** A read-only observer by default, scoped to the selected session generation. */
export function createPiWebSurface(sessionId: string, generation: number, onDefinitiveRejection?: (requestId: string) => void,
  onReadConflict?: () => void) {
  const [status, setStatus] = createSignal<PiWebStatus>();
  const [unavailable, setUnavailable] = createSignal(false);
  const [showUnavailable, setShowUnavailable] = createSignal(false);
  const [mutation, setMutation] = createSignal(false);
  const [mutationError, setMutationError] = createSignal<string>();
  const [attempt, setAttempt] = createSignal<{ requestId: string; target: PiSurface }>();
  const [switchFailure, setSwitchFailure] = createSignal<{ id: string; rejection?: number; observation: number }>();
  const lifetime = new AbortController();
  let read: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let observation = 0;
  // Signal reads stay committed until the batch settles; lock duplicate gestures immediately.
  let sending = false;

  const publish = (next: PiWebStatus) => {
    setStatus(previous => next.surface === 'chat' && previous?.surface === 'chat' && next.chatUrl === undefined
      ? { ...next, chatUrl: previous.chatUrl }
      : next);
    const submitted = attempt();
    if (submitted && !isPiWebSwitchPending(next) && (
      (next.phase === 'cancelled' && next.requestId === submitted.requestId)
      // Code was refused before release. The original Chat remains authoritative;
      // a stale local target would keep its workflow controls disabled.
      || (next.phase === 'failed' && next.surface === 'chat' && next.target === 'terminal'
        && submitted.target === next.target && next.requestId === submitted.requestId)
      || ((next.phase === 'active' || next.phase === 'complete') && next.surface === submitted.target)
    )) {
      setAttempt(undefined);
      setMutationError(undefined);
    }
    setUnavailable(false);
    setShowUnavailable(false);
  };

  const refresh = async () => {
    clearTimeout(timer);
    read?.abort();
    if (lifetime.signal.aborted || isHidden()) return;
    const current = read = new AbortController();
    try {
      const next = await getPiWebStatus(sessionId, generation, AbortSignal.any([current.signal, AbortSignal.timeout(5000)]));
      if (current.signal.aborted) return;
      observation++;
      publish(next);
    } catch (error) {
      if (!current.signal.aborted) {
        const previous = status();
        const transient = !(error instanceof ApiError) || error.status >= 500;
        const settledChat = previous?.surface === 'chat' && !!previous.chatUrl
          && (previous.phase === 'active' || previous.phase === 'complete') && !mutation() && !attempt();
        // A missed poll after returning from a native picker must not resize an
        // already-open composer. Keep the mutation guard immediate.
        if (!settledChat || !transient || unavailable()) setShowUnavailable(true);
        setUnavailable(true);
        if (error instanceof ApiError && error.status === 409) onReadConflict?.();
      }
    } finally {
      // Poll against the just-published status, including cleared attempts and errors.
      onFlush(() => {
        if (current.signal.aborted || isHidden()) return;
        const currentStatus = status();
        const switching = mutation() || isPiWebSwitchPending(currentStatus);
        const settled = (currentStatus?.phase === 'active' || currentStatus?.phase === 'complete')
          && !!currentStatus.surface && !currentStatus.startupQuestion && !unavailable() && !attempt() && !mutationError();
        timer = setTimeout(() => void refresh(), switching ? 1_000 : settled ? SETTLED_POLL_MS : 5_000);
      });
    }
  };

  const onVisibility = () => {
    if (isHidden()) {
      clearTimeout(timer);
      read?.abort();
    } else void refresh();
  };
  onSettled(() => {
    document.addEventListener('visibilitychange', onVisibility);
    if (!read) void refresh();
  });
  onCleanup(() => {
    document.removeEventListener('visibilitychange', onVisibility);
    lifetime.abort();
    read?.abort();
    clearTimeout(timer);
  });

  const sendSwitch = async (target: PiSurface, requestId: string) => {
    const observed = observation;
    sending = true;
    setMutation(true);
    setMutationError(undefined);
    void refresh(); // Read waiting state even if the switch response arrives after the turn settles.
    try {
      const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(10_000)]);
      const next = await requestPiWebSwitch(sessionId, generation, target, requestId, signal);
      if (!lifetime.signal.aborted && observed === observation) publish(next);
    } catch (error) {
      if (!lifetime.signal.aborted) {
        const rejected = error instanceof ApiError && error.status >= 400 && error.status < 500;
        if (rejected && error.status !== 409) onDefinitiveRejection?.(requestId);
        setSwitchFailure({ id: requestId, rejection: rejected ? error.status : undefined, observation });
        if (rejected) setAttempt(undefined);
        setMutationError(rejected ? 'The Pi switch was not accepted.' : 'Could not confirm the switch.');
      }
    } finally {
      if (!lifetime.signal.aborted) {
        sending = false;
        setMutation(false);
        void refresh();
      }
    }
  };

  const retryAttempt = () => {
    const current = status();
    if (current?.recovery === 'reopen-session') return undefined;
    if ((current?.phase === 'failed' || current?.phase === 'uncertain') && current.requestId && current.target) {
      return { requestId: current.requestId, target: current.target };
    }
    return mutationError() ? attempt() : undefined;
  };

  const select = (target: PiSurface) => {
    const current = status();
    if (lifetime.signal.aborted || sending || mutation() || isPiWebSwitchPending(current) || current?.recovery === 'reopen-session') return;
    const retry = retryAttempt();
    if (!retry && current?.surface === target) return;
    if (retry && retry.target !== target) return;
    const requestId = retry?.requestId ?? crypto.randomUUID();
    setAttempt({ requestId, target });
    void sendSwitch(target, requestId);
  };

  return {
    refresh,
    status,
    unavailable,
    showUnavailable,
    mutation,
    submittedSwitch: attempt,
    rejectedSwitchId: () => {
      const failure = switchFailure();
      return failure?.rejection === undefined ? undefined : failure.id;
    },
    canRetryFailedStartup: (requestId: string) => {
      const current = status();
      const failure = switchFailure();
      return !unavailable() && !mutation() && current?.phase === 'failed' && current.requestId === requestId
        && (failure?.id !== requestId || ((failure.rejection === undefined || failure.rejection === 409)
          && observation > failure.observation));
    },
    switchingTarget: () => !mutationError() ? attempt()?.target : undefined,
    mutationError,
    select,
    retry: () => {
      const retry = retryAttempt();
      if (retry) select(retry.target);
    },
    canRetry: () => Boolean(retryAttempt()) && !isPiWebSwitchPending(status()) && !mutation(),
  };
}
