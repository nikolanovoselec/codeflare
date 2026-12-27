import { createEffect, createMemo, createSignal, untrack } from 'solid-js';
import { stageOrder } from '../lib/stages';
import type { InitProgress, InitStage } from '../types';

interface StageTime {
  start: number;
  elapsed: number;
}

interface SurfaceCompletion {
  startedAt: number;
  completedAt: number;
}

// Keep observed completions for the lifetime of the Start, not the view.
const surfaceCompletions = new WeakMap<object, SurfaceCompletion>();

const stageKeys: InitStage[] = ['creating', 'starting', 'syncing', 'verifying', 'mounting', 'ready'];

export function useStageTimings(
  stage: () => InitStage | undefined,
  progress: () => { stage: string } & Pick<InitProgress, 'startedAt' | 'stageStartedAt' | 'startAttempt'> | null,
  preparingSurface: () => boolean = () => false,
) {
  const [stageTimes, setStageTimes] = createSignal<Record<string, StageTime>>({});
  const [currentTime, setCurrentTime] = createSignal(Date.now());
  const [startTime, setStartTime] = createSignal<number>(0);
  const [totalTime, setTotalTime] = createSignal<number | null>(null);
  const [surfaceCompletion, setSurfaceCompletion] = createSignal<SurfaceCompletion>();
  const completedSurfaceTime = () => {
    const completion = surfaceCompletion();
    return completion ? (completion.completedAt - completion.startedAt) / 1000 : null;
  };
  let surfaceStartedAt: number | undefined;
  // Read reactive props in the compute phase. A parent getter may itself
  // create a memo, which is not allowed inside a tracked effect callback.
  createEffect(() => {
    const data = progress();
    return {
      stage: stage(),
      loadingSurface: preparingSurface(),
      attempt: data?.startAttempt,
      startedAt: data?.startedAt,
      observed: data?.stageStartedAt,
      readyAt: data?.stageStartedAt?.ready,
    };
  }, ({ stage: currentStage, loadingSurface, attempt, startedAt, observed, readyAt }, previous) => {
    const now = Date.now();
    const newAttempt = attempt !== previous?.attempt;
    // Writes commit together. Use the new attempt's values here rather than
    // reading the previous attempt's signals back after resetting them.
    let completion = newAttempt ? attempt && surfaceCompletions.get(attempt) : untrack(surfaceCompletion);
    let start = newAttempt ? 0 : untrack(startTime);
    if (newAttempt) {
      surfaceStartedAt = undefined;
      setStageTimes({});
      setTotalTime(null);
    }
    if (!start && currentStage && currentStage !== 'stopped' && currentStage !== 'error') {
      start = startedAt || now;
    }
    setStartTime(start);

    if (loadingSurface) {
      if (!completion) surfaceStartedAt ??= now;
    } else if (surfaceStartedAt !== undefined) {
      if (currentStage === 'ready') {
        completion = { startedAt: surfaceStartedAt, completedAt: now };
        if (attempt) surfaceCompletions.set(attempt, completion);
      }
      surfaceStartedAt = undefined;
    }
    setSurfaceCompletion(completion);
    if (currentStage === 'ready' && !loadingSurface && start > 0 && (newAttempt || untrack(totalTime) === null)) {
      setTotalTime(((completion?.completedAt ?? readyAt ?? now) - start) / 1000);
    }

    if (!currentStage || currentStage === 'stopped' || observed) return;
    setStageTimes(prev => {
      const updated = { ...prev };

      // If this stage hasn't started yet, record its start time
      if (!updated[currentStage]) {
        updated[currentStage] = { start: now, elapsed: 0 };
      }

      // Mark all previous stages as completed with their elapsed times
      stageKeys.forEach(key => {
        if (stageOrder[key] < stageOrder[currentStage] && updated[key]) {
          if (updated[key].elapsed === 0) {
            const nextStageStart = updated[currentStage]?.start || now;
            updated[key] = {
              ...updated[key],
              elapsed: (nextStageStart - updated[key].start) / 1000,
            };
          }
        }
      });

      return updated;
    });
  });

  const clockRunning = createMemo(() => {
    const currentStage = stage();
    return !!currentStage && currentStage !== 'error' && (currentStage !== 'ready' || preparingSurface());
  });
  createEffect(clockRunning, running => {
    if (!running) return;
    const timer = window.setInterval(() => setCurrentTime(Date.now()), 100);
    return () => clearInterval(timer);
  });

  const getElapsedTime = (stageKey: InitStage, getStatus: (key: InitStage) => string): string => {
    if (stageKey === 'ready') {
      if (stage() !== 'ready') return '';
      const elapsed = completedSurfaceTime();
      if (elapsed !== null) return `${elapsed.toFixed(1)}s`;
      if (preparingSurface()) return `${(Math.max(0, currentTime() - (surfaceStartedAt ?? currentTime())) / 1000).toFixed(1)}s`;
      return '';
    }

    const status = getStatus(stageKey);
    const observed = progress()?.stageStartedAt;
    const observedStart = observed?.[stageKey];
    if (observed) {
      if (observedStart === undefined) return '';
      if (status === 'completed') {
        const next = stageKeys.find(key => stageOrder[key] > stageOrder[stageKey] && observed[key] !== undefined);
        return next === undefined ? '' : `${(Math.max(0, observed[next]! - observedStart) / 1000).toFixed(1)}s`;
      }
      if (status === 'active') {
        return `${(Math.max(0, currentTime() - observedStart) / 1000).toFixed(1)}s`;
      }
      return '';
    }

    const stageTime = stageTimes()[stageKey];
    if (!stageTime) return '';
    if (status === 'completed' && stageTime.elapsed > 0) {
      return `${stageTime.elapsed.toFixed(1)}s`;
    }
    if (status === 'active') {
      const elapsed = Math.max(0, currentTime() - stageTime.start) / 1000;
      return `${elapsed.toFixed(1)}s`;
    }
    return '';
  };

  const formatTotalTime = () => {
    const time = totalTime();
    if (time === null) return null;
    return time.toFixed(1);
  };

  return {
    stageTimes,
    currentTime,
    startTime,
    totalTime,
    getElapsedTime,
    completedSurfaceTime,
    formatTotalTime,
  };
}
