import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  dashboardTipsEnabled,
  tipsBusy,
  registerPreferencesDeps,
  loadPreferences,
  updateUserPreferences,
} from '../../stores/preferences';

describe('Preferences Store', () => {
  const mockGetPreferences = vi.fn();
  const mockUpdatePreferences = vi.fn();
  const mockLogger = { warn: vi.fn() };
  const mockSetPreferences = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    registerPreferencesDeps({
      api: {
        getPreferences: mockGetPreferences,
        updatePreferences: mockUpdatePreferences,
      },
      logger: mockLogger,
      setPreferences: mockSetPreferences,
    });
  });

  it('publishes the optimistic tips choice immediately and releases it on rejection', async () => {
    mockUpdatePreferences.mockRejectedValueOnce(new Error('save failed'));
    const saving = updateUserPreferences({ showTips: false });
    expect(tipsBusy()).toBe(true);
    expect(dashboardTipsEnabled({})).toBe(false);
    await expect(saving).rejects.toThrow('save failed');
    expect(tipsBusy()).toBe(false);
  });

  describe('loadPreferences', () => {
    it('loads preferences from API and sets them', async () => {
      const prefs = { lastAgentType: 'claude-code' as const, workspaceSyncEnabled: true };
      mockGetPreferences.mockResolvedValue(prefs);

      await loadPreferences();

      expect(mockGetPreferences).toHaveBeenCalled();
      expect(mockSetPreferences).toHaveBeenCalledWith(prefs);
    });

    it('logs warning on failure', async () => {
      mockGetPreferences.mockRejectedValue(new Error('API error'));

      await loadPreferences();

      expect(mockLogger.warn).toHaveBeenCalled();
      expect(mockSetPreferences).not.toHaveBeenCalled();
    });
  });

  describe('updateUserPreferences', () => {
    it('updates preferences via API and sets them', async () => {
      const updated = { lastAgentType: 'antigravity' as const };
      mockUpdatePreferences.mockResolvedValue(updated);

      await updateUserPreferences({ lastAgentType: 'antigravity' });

      expect(mockUpdatePreferences).toHaveBeenCalledWith({ lastAgentType: 'antigravity' });
      expect(mockSetPreferences).toHaveBeenCalledWith(updated);
    });

    it('persists workspace returned by the preferences API', async () => {
      const updated = { sessionMode: 'advanced' as const, defaultWorkspace: 'vscode' as const };
      mockUpdatePreferences.mockResolvedValue(updated);

      await updateUserPreferences({ defaultWorkspace: 'vscode' });

      expect(mockUpdatePreferences).toHaveBeenCalledWith({ defaultWorkspace: 'vscode' });
      expect(mockSetPreferences).toHaveBeenCalledWith(updated);
    });

    it('logs warning on failure', async () => {
      mockUpdatePreferences.mockRejectedValue(new Error('API error'));

      await updateUserPreferences({ lastAgentType: 'codex' });

      expect(mockLogger.warn).toHaveBeenCalled();
    });
  });
});
