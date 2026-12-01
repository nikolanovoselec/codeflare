import { createSignal, createEffect, onCleanup } from 'solid-js';
import { stageOrder } from '../lib/stages';
import type { InitProgress, InitStage } from '../types';

interface StageTime {
  start: number;
  elapsed: number;
}

const stageKeys: InitStage[] = ['creating', 'starting', 'syncing', 'verifying', 'mounting', 'ready'];

export function useStageTimings(
  stage: () => InitStage | undefined,
  progress: () => { stage: string } & Pick<InitProgress, 'startedAt' | 'stageStartedAt' | 'startAttempt'> | null,
  preparingChat: () => boolean = () => false,
) {
  const [stageTimes, setStageTimes] = createSignal<Record<string, StageTime>>({});
  const [currentTime, setCurrentTime] = createSignal(Date.now());
  const [startTime, setStartTime] = createSignal<number>(0);
  const [totalTime, setTotalTime] = createSignal<number | null>(null);
  const [completedChatTime, setCompletedChatTime] = createSignal<number | null>(null);
  let chatStartedAt: number | undefined;
  let startAttempt: symbol | undefined;
  createEffect(() => {
    const next = progress()?.startAttempt;
    if (next === startAttempt) return;
    startAttempt = next;
    chatStartedAt = undefined;
    setStageTimes({});
    setStartTime(0);
    setTotalTime(null);
    setCompletedChatTime(null);
  });

  // Update current time every 100ms for live elapsed display
  let timerInterval: number | undefined;
  createEffect(() => {
    const currentStage = stage();
    const loadingChat = preparingChat();
    if (loadingChat) {
      chatStartedAt ??= Date.now();
      setCompletedChatTime(null);
    } else if (chatStartedAt !== undefined) {
      if (currentStage === 'ready') setCompletedChatTime((Date.now() - chatStartedAt) / 1000);
      chatStartedAt = undefined;
    }
    if (!currentStage || (currentStage === 'ready' && !loadingChat) || currentStage === 'error') {
      if (timerInterval) {
        clearInterval(timerInterval);
        timerInterval = undefined;
      }
      // Calculate total time when ready (only if startTime was captured)
      if (currentStage === 'ready' && totalTime() === null && startTime() > 0) {
        const readyAt = completedChatTime() === null ? progress()?.stageStartedAt?.ready : undefined;
        setTotalTime(((readyAt ?? Date.now()) - startTime()) / 1000);
      }
      return;
    }
    if (!timerInterval) {
      timerInterval = window.setInterval(() => {
        setCurrentTime(Date.now());
      }, 100);
    }
  });

  onCleanup(() => {
    if (timerInterval) {
      clearInterval(timerInterval);
    }
  });

  // Track stage transitions for elapsed time calculation
  createEffect(() => {
    const currentStage = stage();
    if (!currentStage || currentStage === 'stopped') return;

    // Capture startTime on first real stage transition
    if (!startTime() && currentStage !== 'error') {
      const progressData = progress();
      const ts = progressData?.startedAt || Date.now();
      setStartTime(ts);
    }

    if (progress()?.stageStartedAt) return;
    setStageTimes(prev => {
      const now = Date.now();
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

  const getElapsedTime = (stageKey: InitStage, getStatus: (key: InitStage) => string): string => {
    if (stageKey === 'ready' && !preparingChat()) {
      const elapsed = completedChatTime();
      return stage() === 'ready' && elapsed !== null ? `${elapsed.toFixed(1)}s` : '';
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
        const startedAt = stageKey === 'ready' ? chatStartedAt ?? observedStart : observedStart;
        return `${(Math.max(0, currentTime() - startedAt) / 1000).toFixed(1)}s`;
      }
      return '';
    }

    const stageTime = stageTimes()[stageKey];
    if (!stageTime) return '';
    if (status === 'completed' && stageTime.elapsed > 0) {
      return `${stageTime.elapsed.toFixed(1)}s`;
    }
    if (status === 'active') {
      const startedAt = stageKey === 'ready' ? chatStartedAt ?? stageTime.start : stageTime.start;
      const elapsed = Math.max(0, currentTime() - startedAt) / 1000;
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
    completedChatTime,
    formatTotalTime,
  };
}
