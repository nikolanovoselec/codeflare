import { createStore } from 'solid-js';
import { synchronousSetter } from './store-write';

const [warnings, writeWarnings] = createStore<Record<string, { attempt: symbol; message?: string } | undefined>>({});
const setWarnings = synchronousSetter(writeWarnings);

export const getVibeStartWarning = (id: string) => warnings[id]?.message;
export const clearVibeStartWarning = (id: string) => setWarnings(s => { delete s[id]; });

export function beginVibeStartWarning(id: string) {
  const attempt = Symbol();
  setWarnings(s => { s[id] = { attempt }; });
  return (message?: string) => {
    // A confirmed deletion, dismissal, or newer Start must win over a late result.
    setWarnings(s => {
      if (s[id]?.attempt !== attempt) return;
      if (message) s[id] = { attempt, message };
      else delete s[id];
    });
  };
}

export async function withVibeStartWarning<T>(id: string, start: () => Promise<T>, reportedError: () => string | null): Promise<T> {
  const finish = beginVibeStartWarning(id);
  try {
    const result = await start();
    finish();
    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : 'This Start could not be confirmed.';
    finish(message === reportedError() ? undefined : message);
    throw error;
  }
}
