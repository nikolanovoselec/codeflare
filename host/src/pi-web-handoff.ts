// REQ-AGENT-272: the outgoing writer is fenced and released before the next opens.
export type PiSurface = 'chat' | 'terminal';
export type PiWebAdmission = 'read' | 'work' | 'settle';
export interface PiTranscript {
  id: string;
  cwd: string;
  path: string;
}
export interface PiSwitchRequest {
  generation: number;
  target: PiSurface;
  requestId: string;
}
export interface PiSwitchStatus {
  phase: 'active' | 'waiting' | 'stopping' | 'releasing' | 'opening' | 'complete' | 'failed' | 'uncertain' | 'cancelled';
  surface: PiSurface | null;
  target?: PiSurface;
  requestId?: string;
  recovery?: 'reopen-session';
  resumedFromSavedBranch?: true;
  rebindTerminal?: true;
}
interface RebindAttempt {
  requestId: string;
  prepare: () => Promise<PiTranscript>;
  destination?: PiTranscript;
}
interface Options {
  generation: number;
  initialSurface: PiSurface;
  stopWork(surface: PiSurface): Promise<void>;
  waitForIdle(surface: PiSurface, signal: AbortSignal): Promise<void>;
  canRetryStop?(error: unknown): boolean;
  terminalAvailable?(): boolean;
  // Resolve only after the owned Chat services exit with a verified saved transcript.
  terminateChat?(): Promise<PiTranscript>;
  // Undefined proves release never began and the source needs to settle again.
  release(surface: PiSurface): Promise<PiTranscript | undefined>;
  // False proves no destination writer remains. A throw leaves ownership unknown.
  open(surface: PiSurface, transcript: PiTranscript): Promise<boolean>;
  confirmOpen?(surface: PiSurface, transcript: PiTranscript): boolean;
  onChange?(status: PiSwitchStatus): void;
}

export function createPiWebHandoff(options: Options) {
  let state: PiSwitchStatus = { phase: 'active', surface: options.initialSurface };
  let current: { input: PiSwitchRequest; abort: AbortController; result: Promise<PiSwitchStatus> } | undefined;
  let released: PiTranscript | undefined;
  let forcedRelease = false;
  let retirement: Promise<void> | undefined;
  let rebindAttempt: RebindAttempt | undefined;
  let explicitRequest: string | undefined;
  let modeReceipt: { generation: number; sequence: number; surface: PiSurface } | undefined;
  const rememberMode = (requestId: string, surface: PiSurface) => {
    if (explicitRequest !== requestId) return;
    modeReceipt = { generation: options.generation, sequence: (modeReceipt?.sequence ?? 0) + 1, surface };
    explicitRequest = undefined;
  };
  let retiring = false;
  const requests = new Map<Promise<void>, PiWebAdmission>();

  const status = (): PiSwitchStatus => ({ ...state });
  function set(next: PiSwitchStatus): void {
    // Publish synchronously: private launcher admission changes in this tick.
    // If publishing fails, the next writer must never be opened.
    options.onChange?.(next);
    state = next;
  }
  function permits(surface: PiSurface, kind: PiWebAdmission): boolean {
    if (retiring && kind === 'work') return false;
    // With the old writer already released, the stock Chat frame can open
    // its exact bound transcript and answer a native startup dialog.
    if (state.phase === 'opening') return surface === 'chat' && state.target === 'chat' && kind !== 'work';
    if (state.surface !== surface) return false;
    if (state.phase === 'waiting' || state.phase === 'stopping') return kind !== 'work';
    return state.phase === 'active' || state.phase === 'cancelled' || state.phase === 'complete' || state.phase === 'failed';
  }
  function admit(surface: PiSurface, kind: PiWebAdmission): (() => void) | undefined {
    if (!permits(surface, kind)) return undefined;
    let done!: () => void;
    const pending = new Promise<void>(resolve => { done = resolve; });
    requests.set(pending, kind);
    return () => { requests.delete(pending); done(); };
  }
  function observe(): PiSwitchStatus {
    const { target, requestId } = state;
    // An observation may adopt the exact existing writer, never acquire one.
    if (!current && state.phase === 'uncertain' && target && requestId && released
      && options.confirmOpen?.(target, released)) {
      set({ requestId, target, phase: 'complete', surface: target, ...(forcedRelease && { resumedFromSavedBranch: true }) });
      rememberMode(requestId, target);
      released = undefined;
      rebindAttempt = undefined;
    }
    return status();
  }
  async function transition(input: PiSwitchRequest, restartTerminal: boolean,
    candidate?: () => Promise<PiTranscript>, retire = false, explicit = false): Promise<PiSwitchStatus> {
    if (retiring && !retire) throw new Error('Pi workspace is retiring');
    if (input.generation !== options.generation) throw new Error('Pi workspace generation changed');
    const { requestId, target } = input;
    if (current) {
      if (candidate || current.input.requestId !== requestId || current.input.target !== target) {
        throw new Error('Another Pi switch is in progress');
      }
      return current.result;
    }
    if (state.requestId === requestId && state.target !== target) throw new Error('Switch request target changed');
    if (state.phase === 'uncertain') {
      if (state.requestId !== requestId) throw new Error('The previous Pi writer is unconfirmed');
      return observe();
    }
    if (candidate && (state.surface !== target || !permits(target, 'work'))) {
      throw new Error(target === 'chat' ? 'Chat is not active' : 'Terminal is not active');
    }
    // A failed drain still has its source. Retrying its request is a
    // rebind, not a request to stay in the already-selected surface.
    const retry = !retire && state.phase === 'failed' && state.requestId === requestId
      && rebindAttempt?.requestId === requestId ? rebindAttempt : undefined;
    const rebind = retry ?? (candidate ? { requestId, prepare: candidate } : undefined);
    if (!rebind && !retire && state.surface === target && !(restartTerminal && target === 'terminal')) return status();
    if (!state.surface && (state.requestId !== requestId || !released)) throw new Error('Retry the previous Pi switch');
    const source = state.surface;
    // Check before Abort, not after giving up a usable Chat writer. A live
    // primary is necessary but never substitutes for the exact launch receipt.
    if (explicit && source === 'chat' && target === 'terminal' && options.terminalAvailable?.() === false) {
      set({ requestId, target, phase: 'failed', surface: source });
      return status();
    }
    if (!source && rebind && !rebind.destination) throw new Error('The requested Pi transcript is unavailable');
    if (source) {
      forcedRelease = false;
      rebindAttempt = rebind;
      explicitRequest = explicit && source !== target ? requestId : undefined;
    }
    const abort = new AbortController();
    const attempt = { requestId, target, ...(rebind && target === 'terminal' && { rebindTerminal: true as const }) };
    if (source) set({ ...attempt, phase: 'waiting', surface: source });
    const result = Promise.resolve().then(async () => {
      if (source) {
        let retriedStop = false;
        // Only the Host-owned stop and observation are repeatable. An
        // uncertain release or destination launch must never be replayed.
        const recoverStop = async (run: () => Promise<void>) => {
          try { await run(); }
          catch (error) {
            if (retiring || !explicit || source !== 'chat' || target !== 'terminal' || retriedStop
              || abort.signal.aborted || !options.canRetryStop?.(error)) throw error;
            retriedStop = true;
            await run();
          }
        };
        let releasing = false;
        const fenceRelease = async () => {
          if (!releasing) set({ ...attempt, phase: 'releasing', surface: source });
          releasing = true;
          // Reads can open stock sessions. Drain them and any admitted answers.
          await Promise.all(requests.keys());
        };
        try {
          // Earlier admitted web POSTs may start work after admission. Wait for
          // them before reading runtime idle; track later dialog/abort I/O too.
          await new Promise<void>((resolve, reject) => {
            const cancelled = () => reject(abort.signal.reason);
            if (abort.signal.aborted) { cancelled(); return; }
            abort.signal.addEventListener('abort', cancelled, { once: true });
            void Promise.all([...requests].filter(([, kind]) => kind === 'work').map(([done]) => done)).then(() => {
              abort.signal.removeEventListener('abort', cancelled);
              resolve();
            });
          });
          abort.signal.throwIfAborted();
          set({ ...attempt, phase: 'stopping', surface: source });
          await recoverStop(() => options.stopWork(source));
          do {
            await recoverStop(() => options.waitForIdle(source, abort.signal));
            await fenceRelease();
            released = await options.release(source);
            if (!released) {
              set({ ...attempt, phase: 'stopping', surface: source });
              releasing = false;
            }
          } while (!released);
        } catch {
          if (!retiring && explicit && source === 'chat' && target === 'terminal' && !abort.signal.aborted && options.terminateChat) {
            // Terminate the owned runtime rather than waiting for a stuck or
            // unacknowledged prompt. No destination opens until it has exited.
            try {
              await fenceRelease();
              released = await options.terminateChat();
              forcedRelease = true;
            } catch {
              set({ ...attempt, phase: 'uncertain', surface: null });
              return status();
            }
          } else {
            set(releasing ? { ...attempt, phase: 'uncertain', surface: null }
              : { ...attempt, phase: abort.signal.aborted ? 'cancelled' : 'failed', surface: source });
            return status();
          }
        }
      }
      if (retire) {
        set({ ...attempt, phase: 'complete', surface: null });
        return status();
      }
      let transcript = rebind?.destination ?? released;
      if (!transcript) throw new Error('No Pi transcript was released');
      if (rebind && !rebind.destination) {
        if (retiring) {
          set({ ...attempt, phase: 'failed', surface: null });
          return status();
        }
        try { transcript = rebind.destination = await rebind.prepare(); }
        catch {
          set({ ...attempt, phase: 'failed', surface: null, recovery: 'reopen-session' });
          return status();
        }
      }
      set({ ...attempt, phase: 'opening', surface: null });
      let opened: boolean;
      try { opened = await options.open(target, transcript); }
      catch {
        set({ ...attempt, phase: 'uncertain', surface: null });
        return status();
      }
      if (!opened && restartTerminal && source === 'terminal' && target === 'terminal') {
        // A proven unused grant leaves the same usable shell. A new explicit
        // invocation can try again, or the user can switch away from Terminal.
        set({ phase: 'active', surface: 'terminal' });
        released = undefined;
      } else {
        set({ ...attempt, phase: opened ? 'complete' : 'failed', surface: opened ? target : null,
          ...(opened && forcedRelease && { resumedFromSavedBranch: true }) });
        if (opened) { rememberMode(requestId, target); released = undefined; rebindAttempt = undefined; }
      }
      return status();
    }).finally(() => { current = undefined; });
    current = { input, abort, result };
    return result;
  }
  function switchTo(input: PiSwitchRequest, restartTerminal = false) {
    return transition(input, restartTerminal);
  }
  function switchWorkspace(input: PiSwitchRequest) {
    return transition(input, false, undefined, false, true);
  }
  function rebindChat(input: Omit<PiSwitchRequest, 'target'>, candidate: () => Promise<PiTranscript>) {
    return transition({ ...input, target: 'chat' }, false, candidate);
  }
  function rebindTerminal(input: Omit<PiSwitchRequest, 'target'>, candidate: () => Promise<PiTranscript>) {
    return transition({ ...input, target: 'terminal' }, false, candidate);
  }
  function retire(requestId: string): Promise<void> {
    retiring = true;
    retirement ??= (async () => {
      await current?.result;
      if (!state.surface) {
        if (state.phase === 'failed' && released) return;
        throw new Error('Could not retire the unconfirmed Pi writer');
      }
      const result = await transition({ generation: options.generation, target: 'chat', requestId }, false, undefined, true);
      if (result.phase !== 'complete' || result.surface !== null) throw new Error('Could not retire the Pi writer');
    })();
    return retirement;
  }
  function cancel(input: Pick<PiSwitchRequest, 'generation' | 'requestId'>): boolean {
    if (retiring || input.generation !== options.generation || state.phase !== 'waiting'
      || current?.input.requestId !== input.requestId) return false;
    current.abort.abort();
    return true;
  }
  function openInitialChat(requestId: string, transcript: PiTranscript): Promise<PiSwitchStatus> {
    if (state.phase !== 'active' || state.surface !== 'chat' || current) throw new Error('Pi workspace already initialized');
    released = transcript;
    set({ phase: 'opening', surface: null, target: 'chat', requestId });
    return switchTo({ generation: options.generation, target: 'chat', requestId });
  }
  return { status, observe, switchTo, switchWorkspace, modeReceipt: () => modeReceipt, rebindChat, rebindTerminal, retire, openInitialChat, cancel, permits, admit };
}
