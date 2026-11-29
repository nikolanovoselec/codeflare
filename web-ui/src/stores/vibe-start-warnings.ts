import { createStore } from 'solid-js/store';

const [warnings, setWarnings] = createStore<Record<string, { attempt: symbol; message?: string } | undefined>>({});

export const getVibeStartWarning = (id: string) => warnings[id]?.message;
export const clearVibeStartWarning = (id: string) => setWarnings(id, undefined);

export function beginVibeStartWarning(id: string) {
  const attempt = Symbol();
  setWarnings(id, { attempt, message: undefined });
  return (message?: string) => {
    // A confirmed deletion, dismissal, or newer Start must win over a late result.
    if (warnings[id]?.attempt === attempt) {
      if (message) setWarnings(id, { attempt, message });
      else clearVibeStartWarning(id);
    }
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
