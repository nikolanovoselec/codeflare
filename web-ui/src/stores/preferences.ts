import { createSignal } from 'solid-js';
import { publishStore } from './store-write';
import { applyPersonalAppearance, branding } from '../lib/brand';
import type { UserPreferences } from '../types';

/**
 * User Preferences Store
 *
 * Handles loading and updating user preferences.
 * Extracted from session.ts (FIX-13) for separation of concerns.
 * Uses dependency injection (registerPreferencesDeps) for testability.
 */

// Dependency injection types
interface PreferencesApi {
  getPreferences: () => Promise<UserPreferences>;
  updatePreferences: (prefs: Partial<UserPreferences>) => Promise<UserPreferences>;
}

interface PreferencesLogger {
  warn: (...args: unknown[]) => void;
}

let api: PreferencesApi | null = null;
let log: PreferencesLogger | null = null;
let setPreferences: ((prefs: UserPreferences) => void) | null = null;

/**
 * Register dependencies for the preferences store.
 * Must be called before using loadPreferences/updatePreferences.
 */
export function registerPreferencesDeps(deps: {
  api: PreferencesApi;
  logger: PreferencesLogger;
  setPreferences: (prefs: UserPreferences) => void;
}): void {
  api = deps.api;
  log = deps.logger;
  setPreferences = deps.setPreferences;
}

const [pendingTips, setPendingTips] = createSignal<boolean>();
const [loadingTips, setLoadingTips] = createSignal(false);
let owner: string | undefined;
let generation = 0;
let appearanceRevision = 0;

export function dashboardTipsEnabled(prefs: UserPreferences): boolean {
  const { tipsDefault, tipsRevision } = branding();
  // The server omits reset preferences. Branding can also advance in this tab.
  const current = prefs.tipsRevision !== undefined && prefs.tipsRevision >= tipsRevision;
  const effective = current ? prefs.showTips ?? prefs.tipsDefault ?? tipsDefault : tipsDefault;
  return pendingTips() ?? (!loadingTips() && effective);
}

export const tipsBusy = () => loadingTips() || pendingTips() !== undefined;

export async function loadPreferences(user = owner): Promise<void> {
  if (!api || !setPreferences) return;
  if (user !== owner) {
    owner = user;
    generation++;
    publishStore(() => setPendingTips(undefined));
    applyPersonalAppearance();
    setPreferences({ appearance: undefined, strictGraphValidation: undefined, showTips: undefined, tipsDefault: undefined, tipsRevision: undefined });
  }
  const current = generation;
  const revision = ++appearanceRevision;
  publishStore(() => setLoadingTips(true));
  try {
    const prefs = await api.getPreferences();
    // The session store merges preference patches, so explicitly remove overrides absent after a reset.
    if (current !== generation) return;
    const { appearance, ...rest } = prefs;
    const fresh = revision === appearanceRevision;
    if (fresh) applyPersonalAppearance(appearance);
    setPreferences({ strictGraphValidation: undefined, showTips: undefined, tipsDefault: undefined, tipsRevision: undefined, ...rest,
      ...(fresh ? { appearance } : {}) });
  } catch (err) {
    log?.warn('[Preferences] Failed to load preferences:', err);
  } finally {
    if (current === generation) publishStore(() => setLoadingTips(false));
  }
}

export async function updateUserPreferences(prefs: Partial<UserPreferences>): Promise<void> {
  if (!api || !setPreferences) return;
  const current = generation;
  const editingAppearance = prefs.appearance !== undefined;
  const editingTips = prefs.showTips !== undefined;
  if (editingTips) publishStore(() => setPendingTips(prefs.showTips));
  try {
    const updated = { ...await api.updatePreferences(prefs) };
    if (current !== generation) return;
    if (editingAppearance) {
      if (!updated.appearance) throw new Error('Appearance not saved');
      appearanceRevision++;
      applyPersonalAppearance(updated.appearance);
      setPreferences({ appearance: updated.appearance });
      return;
    }
    delete updated.appearance;
    if (editingTips) {
      if (updated.showTips !== prefs.showTips || updated.tipsRevision === undefined) throw new Error('Tips choice not saved');
      // A late tips-only reply must not overwrite a newer general preference save.
      if (Object.keys(prefs).length === 1) {
        setPreferences({ showTips: updated.showTips, tipsRevision: updated.tipsRevision, tipsDefault: updated.tipsDefault });
        return;
      }
    } else {
      // An unrelated PATCH may have started before a more recent tips choice.
      delete updated.showTips;
      delete updated.tipsDefault;
      delete updated.tipsRevision;
    }
    setPreferences(updated);
  } catch (err) {
    log?.warn('[Preferences] Failed to update preferences:', err);
    if ((editingTips || editingAppearance) && current === generation) throw err;
  } finally {
    if (editingTips && current === generation) publishStore(() => setPendingTips(undefined));
  }
}
