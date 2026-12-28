import type { SessionTerminals, TerminalTab, TileLayout } from '../types';
import { logger } from '../lib/logger';
import { MAX_TERMINALS_PER_SESSION } from '../lib/constants';
import {
  LAYOUT_MIN_TABS,
  getBestLayoutForTabCount,
  isLayoutCompatible,
} from './tiling';

const TERMINALS_STORAGE_KEY = 'codeflare:terminalsPerSession';
const TERMINAL_ID_PATTERN = /^[1-6]$/;

function createTabOne(): TerminalTab {
  return { id: '1', createdAt: new Date().toISOString() };
}

function normalizeSessionTerminals(terminals: SessionTerminals): SessionTerminals {
  const tabMap = new Map<string, TerminalTab>();
  for (const tab of terminals.tabs || []) {
    if (typeof tab?.id !== 'string' || !TERMINAL_ID_PATTERN.test(tab.id)) continue;
    if (!tabMap.has(tab.id)) {
      tabMap.set(tab.id, tab);
    }
  }

  if (!tabMap.has('1')) {
    tabMap.set('1', createTabOne());
  }

  const sourceOrder = terminals.tabOrder && terminals.tabOrder.length > 0
    ? terminals.tabOrder
    : Array.from(tabMap.keys());

  const normalizedOrder: string[] = ['1'];
  for (const tabId of sourceOrder) {
    if (tabId === '1') continue;
    if (!tabMap.has(tabId)) continue;
    if (!normalizedOrder.includes(tabId)) {
      normalizedOrder.push(tabId);
    }
  }

  for (const tabId of tabMap.keys()) {
    if (tabId === '1') continue;
    if (!normalizedOrder.includes(tabId)) {
      normalizedOrder.push(tabId);
    }
  }

  const normalizedTabs = normalizedOrder
    .map((tabId) => tabMap.get(tabId))
    .filter((tab): tab is TerminalTab => Boolean(tab));

  const normalizedActiveTabId = terminals.activeTabId && normalizedOrder.includes(terminals.activeTabId)
    ? terminals.activeTabId
    : '1';
  const persistedLayout = terminals.tiling?.layout;
  const normalizedTiling = terminals.tiling?.enabled === true
    && typeof persistedLayout === 'string'
    && Object.prototype.hasOwnProperty.call(LAYOUT_MIN_TABS, persistedLayout)
    && isLayoutCompatible(persistedLayout as TileLayout, normalizedTabs.length)
    ? { enabled: true, layout: persistedLayout as TileLayout }
    : { enabled: false, layout: 'tabbed' as const };

  return {
    tabs: normalizedTabs,
    activeTabId: normalizedActiveTabId,
    tabOrder: normalizedOrder,
    tiling: normalizedTiling,
  };
}

export function loadTerminalsFromStorage(): Record<string, SessionTerminals> {
  try {
    const stored = localStorage.getItem(TERMINALS_STORAGE_KEY);
    if (stored) {
      const parsed = JSON.parse(stored) as Record<string, SessionTerminals>;
      if (!parsed || typeof parsed !== 'object') {
        return {};
      }

      const normalized: Record<string, SessionTerminals> = {};
      for (const [sessionId, terminals] of Object.entries(parsed)) {
        if (!terminals || typeof terminals !== 'object') continue;
        if (!Array.isArray(terminals.tabs)) continue;
        normalized[sessionId] = normalizeSessionTerminals(terminals);
      }
      return normalized;
    }
  } catch (err) {
    logger.warn('[SessionStore] Failed to load terminals from storage:', err);
  }
  return {};
}

export function saveTerminalsToStorage(terminalsPerSession: Record<string, SessionTerminals>): void {
  try {
    localStorage.setItem(TERMINALS_STORAGE_KEY, JSON.stringify(terminalsPerSession));
  } catch (err) {
    logger.warn('[SessionStore] Failed to save terminals to storage:', err);
  }
}

type SessionState = {
  terminalsPerSession: Record<string, SessionTerminals>;
};

type StateGetter = () => SessionState;
type StateSetter = (fn: (s: SessionState) => void) => void;
type TerminalStoreRef = {
  dispose: (sessionId: string, terminalId: string) => void;
  disposeSession: (sessionId: string) => void;
  triggerLayoutResize: () => void;
};

let getState: StateGetter;
let setStateFn: StateSetter;
let terminalStoreRef: TerminalStoreRef;
let saveFn: (terminals: SessionState['terminalsPerSession']) => void;

export function registerTabsDeps(
  stateGetter: StateGetter,
  stateSetter: StateSetter,
  terminal: TerminalStoreRef,
  save: (terminals: SessionState['terminalsPerSession']) => void,
) {
  getState = stateGetter;
  setStateFn = stateSetter;
  terminalStoreRef = terminal;
  saveFn = save;
}

export function initializeTerminalsForSession(sessionId: string): void {
  const state = getState();
  if (state.terminalsPerSession[sessionId]) {
    const normalized = normalizeSessionTerminals(state.terminalsPerSession[sessionId]);
    setStateFn((s) => {
      s.terminalsPerSession[sessionId] = normalized;
      saveFn(s.terminalsPerSession);
    });
    return;
  }

  const persisted = loadTerminalsFromStorage()[sessionId];
  if (persisted) {
    const normalized = normalizeSessionTerminals(persisted);
    setStateFn((s) => {
      s.terminalsPerSession[sessionId] = normalized;
      saveFn(s.terminalsPerSession);
    });
    return;
  }

  resetTerminalsForSession(sessionId);
}

export function resetTerminalsForSession(sessionId: string): void {
  setStateFn((s) => {
    s.terminalsPerSession[sessionId] = {
      tabs: [createTabOne()],
      activeTabId: '1',
      tabOrder: ['1'],
      tiling: { enabled: false, layout: 'tabbed' },
    };
    saveFn(s.terminalsPerSession);
  });
}

export function addTerminalTab(sessionId: string): string | null {
  let newId: string | null = null;
  let resize = false;
  // During a settled callback only the draft sees tabs added earlier in the
  // same turn. Allocate, update and persist from that single view.
  setStateFn(s => {
    const terminals = s.terminalsPerSession[sessionId];
    if (!terminals || terminals.tabs.length >= MAX_TERMINALS_PER_SESSION) return;
    const existingIds = new Set(terminals.tabs.map(t => t.id));
    for (let i = 1; i <= MAX_TERMINALS_PER_SESSION; i++) {
      if (!existingIds.has(String(i))) {
        newId = String(i);
        break;
      }
    }
    if (!newId) return;

    terminals.tabs.push({ id: newId, createdAt: new Date().toISOString(), manual: true });
    terminals.activeTabId = newId;
    if (terminals.tabOrder) terminals.tabOrder.push(newId);
    else terminals.tabOrder = terminals.tabs.map(tab => tab.id);

    // Don't expand a user-chosen layout when the new tab exceeds its slots.
    const tiling = terminals.tiling;
    if (tiling?.enabled && terminals.tabs.length > LAYOUT_MIN_TABS[tiling.layout as TileLayout]) {
      terminals.tiling = { enabled: false, layout: 'tabbed' };
    }
    resize = terminals.tiling?.enabled === true;
    saveFn(s.terminalsPerSession);
  });
  if (resize) terminalStoreRef.triggerLayoutResize();
  return newId;
}

export function removeTerminalTab(sessionId: string, terminalId: string): boolean {
  if (terminalId === '1') {
    return false;
  }

  const state = getState();
  const terminals = state.terminalsPerSession[sessionId];
  if (!terminals || terminals.tabs.length <= 1) {
    return false;
  }

  terminalStoreRef.dispose(sessionId, terminalId);

  setStateFn((s) => {
    const tabs = s.terminalsPerSession[sessionId].tabs;
    s.terminalsPerSession[sessionId].tabs = tabs.filter((t: TerminalTab) => t.id !== terminalId);

    if (s.terminalsPerSession[sessionId].tabOrder) {
      s.terminalsPerSession[sessionId].tabOrder = s.terminalsPerSession[sessionId].tabOrder.filter(
        (id: string) => id !== terminalId
      );
    }

    if (s.terminalsPerSession[sessionId].activeTabId === terminalId) {
      s.terminalsPerSession[sessionId].activeTabId =
        s.terminalsPerSession[sessionId].tabs[0]?.id || null;
    }

    const newTabCount = s.terminalsPerSession[sessionId].tabs.length;
    const currentTiling = s.terminalsPerSession[sessionId].tiling;
    if (currentTiling?.enabled && !isLayoutCompatible(currentTiling.layout as TileLayout, newTabCount)) {
      const downgradedLayout = getBestLayoutForTabCount(newTabCount);
      s.terminalsPerSession[sessionId].tiling = {
        enabled: downgradedLayout !== 'tabbed',
        layout: downgradedLayout,
      };
    }
    saveFn(s.terminalsPerSession);
  });

  terminalStoreRef.triggerLayoutResize();

  return true;
}

export function setActiveTerminalTab(sessionId: string, terminalId: string): void {
  setStateFn((s) => {
    if (s.terminalsPerSession[sessionId]) {
      s.terminalsPerSession[sessionId].activeTabId = terminalId;
    }
    saveFn(s.terminalsPerSession);
  });
}

export function getTerminalsForSession(sessionId: string): SessionTerminals | null {
  return getState().terminalsPerSession[sessionId] || null;
}

export function reorderTerminalTabs(sessionId: string, newOrder: string[]): boolean {
  const state = getState();
  const terminals = state.terminalsPerSession[sessionId];
  if (!terminals) return false;

  if (newOrder[0] !== '1') return false;

  const existingIds = new Set(terminals.tabs.map(t => t.id));
  const newIds = new Set(newOrder);

  if (existingIds.size !== newIds.size) return false;

  for (const id of existingIds) {
    if (!newIds.has(id)) return false;
  }

  for (const id of newIds) {
    if (!existingIds.has(id)) return false;
  }

  setStateFn((s) => {
    s.terminalsPerSession[sessionId].tabOrder = [...newOrder];
    saveFn(s.terminalsPerSession);
  });

  return true;
}

export function updateTerminalLabel(sessionId: string, terminalId: string, processName: string): void {
  setStateFn((s) => {
    const terminals = s.terminalsPerSession[sessionId];
    if (!terminals) return;
    const tab = terminals.tabs.find((t: TerminalTab) => t.id === terminalId);
    if (tab) {
      tab.processName = processName;
    }
  });
}

export function cleanupTerminalsForSession(sessionId: string): void {
  terminalStoreRef.disposeSession(sessionId);

  setStateFn((s) => {
    delete s.terminalsPerSession[sessionId];
    saveFn(s.terminalsPerSession);
  });
}
