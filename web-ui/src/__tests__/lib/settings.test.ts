import { describe, it, expect, beforeEach } from 'vitest';
import { loadSettings, saveSettings, hexToHSL, isValidHex, defaultSettings, applyAccentColor, accentContrast } from '../../lib/settings';

describe('settings', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  describe('loadSettings', () => {
    it.each([true, false])('does not carry a browser-only tips value (%s) into unrelated saves', showTips => {
      localStorage.setItem('codeflare-settings', JSON.stringify({ showTips, accentColor: '#ff0000' }));
      const settings = loadSettings();
      expect(settings).not.toHaveProperty('showTips');
      saveSettings({ ...settings, clipboardAccess: true });
      const saved = JSON.parse(localStorage.getItem('codeflare-settings')!);
      expect(saved).toMatchObject({ clipboardAccess: true });
      expect(saved).not.toHaveProperty('accentColor');
      expect(saved).not.toHaveProperty('showTips');
    });

    it('returns defaults when localStorage is empty', () => {
      const settings = loadSettings();
      expect(settings).toEqual(defaultSettings);
    });

    it('returns saved settings merged with defaults', () => {
      localStorage.setItem('codeflare-settings', JSON.stringify({ clipboardAccess: true }));
      const settings = loadSettings();
      expect(settings.clipboardAccess).toBe(true);
    });

    it('returns defaults for invalid JSON', () => {
      localStorage.setItem('codeflare-settings', 'not-valid-json');
      const settings = loadSettings();
      expect(settings).toEqual(defaultSettings);
    });

    it('preserves all fields from saved settings', () => {
      const custom = { clipboardAccess: true };
      localStorage.setItem('codeflare-settings', JSON.stringify(custom));
      const settings = loadSettings();
      expect(settings).toEqual({ ...defaultSettings, ...custom });
    });

    it('should default clipboardAccess to false', () => {
      const settings = loadSettings();
      expect(settings.clipboardAccess).toBe(false);
    });
  });

  describe('saveSettings', () => {
    it('persists settings to localStorage', () => {
      const settings = { clipboardAccess: true };
      saveSettings(settings);
      const stored = JSON.parse(localStorage.getItem('codeflare-settings')!);
      expect(stored.clipboardAccess).toBe(true);
    });

    it('can be loaded back after saving', () => {
      const settings = { clipboardAccess: true };
      saveSettings(settings);
      const loaded = loadSettings();
      expect(loaded.clipboardAccess).toBe(true);
    });
  });

  describe('hexToHSL', () => {
    it('converts pure red (#ff0000)', () => {
      const hsl = hexToHSL('#ff0000');
      expect(hsl).toEqual({ h: 0, s: 100, l: 50 });
    });

    it('converts pure green (#00ff00)', () => {
      const hsl = hexToHSL('#00ff00');
      expect(hsl).toEqual({ h: 120, s: 100, l: 50 });
    });

    it('converts pure blue (#0000ff)', () => {
      const hsl = hexToHSL('#0000ff');
      expect(hsl).toEqual({ h: 240, s: 100, l: 50 });
    });

    it('converts white (#ffffff)', () => {
      const hsl = hexToHSL('#ffffff');
      expect(hsl).toEqual({ h: 0, s: 0, l: 100 });
    });

    it('converts black (#000000)', () => {
      const hsl = hexToHSL('#000000');
      expect(hsl).toEqual({ h: 0, s: 0, l: 0 });
    });

    it('handles 3-digit hex (#f00)', () => {
      const hsl = hexToHSL('#f00');
      expect(hsl).toEqual({ h: 0, s: 100, l: 50 });
    });

    it('handles hex without # prefix', () => {
      const hsl = hexToHSL('8b5cf6');
      expect(hsl).not.toBeNull();
      expect(hsl!.h).toBeGreaterThan(0);
    });

    it('returns null for invalid hex', () => {
      expect(hexToHSL('xyz')).toBeNull();
      expect(hexToHSL('#gggggg')).toBeNull();
      expect(hexToHSL('')).toBeNull();
    });
  });

  describe('isValidHex', () => {
    it('validates 6-digit hex with #', () => {
      expect(isValidHex('#ff0000')).toBe(true);
      expect(isValidHex('#8b5cf6')).toBe(true);
    });

    it('validates 3-digit hex with #', () => {
      expect(isValidHex('#f00')).toBe(true);
    });

    it('validates hex without #', () => {
      expect(isValidHex('ff0000')).toBe(true);
      expect(isValidHex('abc')).toBe(true);
    });

    it('rejects invalid hex', () => {
      expect(isValidHex('xyz')).toBe(false);
      expect(isValidHex('#gg0000')).toBe(false);
      expect(isValidHex('')).toBe(false);
      expect(isValidHex('#12345')).toBe(false);
    });
  });

  describe('accentContrast', () => {
    it('returns warm near-black for bright accents', () => {
      expect(accentContrast('#ff5c3c')).toBe('#160a06'); // coral default (YIQ ~137)
      expect(accentContrast('#ffffff')).toBe('#160a06'); // white
      expect(accentContrast('#22c55e')).toBe('#160a06'); // light green
    });

    it('returns near-white for dark / deeply saturated accents', () => {
      expect(accentContrast('#ff0000')).toBe('#fafafa'); // pure red (YIQ ~76)
      expect(accentContrast('#000000')).toBe('#fafafa'); // black
      expect(accentContrast('#3b82f6')).toBe('#fafafa'); // the old blue default
    });

    it('handles 3-digit hex and hex without #', () => {
      expect(accentContrast('#f00')).toBe('#fafafa');
      expect(accentContrast('ffffff')).toBe('#160a06');
    });
  });

  describe('applyAccentColor', () => {
    it.each([
      ['#00BAFF', '#075b99', '#fff'], ['#fff', '#ffffff', '#000'],
      ['#2e166d', '#2e166d', '#fff'], ['#f00', '#ff0000', '#000'],
    ])('keeps the Dashboard launch action readable for %s and restores the theme on reset', (accent, fill, ink) => {
      const root = document.documentElement.style;
      applyAccentColor(accent);
      expect(root.getPropertyValue('--dashboard-action-fill')).toBe(fill);
      expect(root.getPropertyValue('--dashboard-action-ink')).toBe(ink);
      applyAccentColor();
      expect(root.getPropertyValue('--dashboard-action-fill')).toBe('');
      expect(root.getPropertyValue('--dashboard-action-ink')).toBe('');
    });

    it('keeps the enabled launch label above 4.5:1 including extreme accents', () => {
      const luminance = (hex: string) => {
        const digits = hex.length === 4 ? hex.slice(1).replace(/./g, '$&$&') : hex.slice(1);
        const channels = [0, 2, 4].map(i => parseInt(digits.slice(i, i + 2), 16) / 255)
          .map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
        return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
      };
      const color = (part: string) => luminance(document.documentElement.style.getPropertyValue(`--dashboard-action-${part}`));
      try {
        for (const accent of ['#00BAFF', '#fff', '#000', '#777', '#757575', '#f00', '#2e166d', '#fb0']) {
          applyAccentColor(accent);
          const ink = color('ink');
          const surface = color('fill');
          expect((Math.max(ink, surface) + 0.05) / (Math.min(ink, surface) + 0.05)).toBeGreaterThanOrEqual(4.5);
        }
      } finally { applyAccentColor(); }
    });

    it('sets CSS custom properties for valid hex', () => {
      applyAccentColor('#ff0000');
      const root = document.documentElement.style;
      expect(root.getPropertyValue('--accent-hue')).toBe('0');
      expect(root.getPropertyValue('--accent-s')).toBe('100%');
      expect(root.getPropertyValue('--accent-l')).toBe('50%');
    });

    it('sets a readable --color-accent-contrast for the active accent', () => {
      const root = document.documentElement.style;
      applyAccentColor('#ff5c3c'); // bright coral -> near-black foreground
      expect(root.getPropertyValue('--color-accent-contrast')).toBe('#160a06');
      applyAccentColor('#ff0000'); // dark-ish red -> near-white foreground
      expect(root.getPropertyValue('--color-accent-contrast')).toBe('#fafafa');
    });

    it('removes CSS custom properties when no color provided', () => {
      // First set, then clear
      applyAccentColor('#ff0000');
      applyAccentColor(undefined);
      const root = document.documentElement.style;
      expect(root.getPropertyValue('--accent-hue')).toBe('');
      expect(root.getPropertyValue('--color-accent-contrast')).toBe('');
    });

    it('removes CSS custom properties for invalid hex', () => {
      applyAccentColor('#ff0000');
      applyAccentColor('not-a-color');
      const root = document.documentElement.style;
      expect(root.getPropertyValue('--accent-hue')).toBe('');
      expect(root.getPropertyValue('--color-accent-contrast')).toBe('');
    });
  });
});
