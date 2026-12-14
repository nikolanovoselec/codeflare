import { createContext } from 'solid-js';
import { sessionStore } from '../stores/session';
import { resolveTerminalMode, type SessionWithStatus } from '../types';
import { isVibeSession } from './session-presentation';

export function terminalIdForSession(session: Pick<SessionWithStatus, 'id' | 'terminalMode'>) {
  return resolveTerminalMode(session.terminalMode) === 'herdr'
    ? '1'
    : sessionStore.getTerminalsForSession(session.id)?.activeTabId || '1';
}

// Only Layout knows which live surface is displayed during a handoff. A
// catalog Chat choice by itself is never evidence of a connected Chat.
export type PresenceSource = 'terminal' | 'chat-connected' | 'chat-disconnected';
export const SessionPresence = createContext<(session: SessionWithStatus) => PresenceSource>(
  session => isVibeSession(session) ? 'chat-disconnected' : 'terminal',
);
