export interface Settings {
  accentColor?: string;
  showButtonLabels?: boolean;
  showTips?: boolean;
  samsungAddressBarTop?: boolean;
  clipboardAccess?: boolean;
}

/** Convert a hex color string to HSL values */
export function hexToHSL(hex: string): { h: number; s: number; l: number } | null {
  const clean = hex.replace(/^#/, '');
  if (!/^[0-9a-fA-F]{3}$|^[0-9a-fA-F]{6}$/.test(clean)) return null;

  let r: number, g: number, b: number;
  if (clean.length === 3) {
    r = parseInt(clean[0] + clean[0], 16) / 255;
    g = parseInt(clean[1] + clean[1], 16) / 255;
    b = parseInt(clean[2] + clean[2], 16) / 255;
  } else {
    r = parseInt(clean.slice(0, 2), 16) / 255;
    g = parseInt(clean.slice(2, 4), 16) / 255;
    b = parseInt(clean.slice(4, 6), 16) / 255;
  }

  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;

  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
    else if (max === g) h = ((b - r) / d + 2) / 6;
    else h = ((r - g) / d + 4) / 6;
  }

  return {
    h: Math.round(h * 360),
    s: Math.round(s * 100),
    l: Math.round(l * 100),
  };
}

/** Validate a hex color string (with or without #) */
export function isValidHex(hex: string): boolean {
  const clean = hex.replace(/^#/, '');
  return /^[0-9a-fA-F]{3}$|^[0-9a-fA-F]{6}$/.test(clean);
}

/**
 * Pick a readable foreground to place ON the accent. Bright accents (cyan,
 * yellows, light greens) read better with a warm near-black; dark or
 * deeply saturated accents need white. Uses the classic YIQ brightness threshold
 * (>= 128 = light background -> dark text). Expects a valid hex.
 */
export function accentContrast(hex: string): string {
  const clean = hex.replace(/^#/, '');
  let r: number, g: number, b: number;
  if (clean.length === 3) {
    r = parseInt(clean[0] + clean[0], 16);
    g = parseInt(clean[1] + clean[1], 16);
    b = parseInt(clean[2] + clean[2], 16);
  } else {
    r = parseInt(clean.slice(0, 2), 16);
    g = parseInt(clean.slice(2, 4), 16);
    b = parseInt(clean.slice(4, 6), 16);
  }
  const yiq = (r * 299 + g * 587 + b * 114) / 1000;
  return yiq >= 128 ? '#160a06' : '#fafafa';
}

// The launch action uses the exact chosen fill, not the rounded HSL theme.
// Compare the WCAG contrast of black and white against its relative luminance.
function dashboardAction(hex: string) {
  const digits = hex.replace(/^#/, '').toLowerCase();
  const accent = digits.length === 3 ? digits.replace(/./g, '$&$&') : digits;
  const fill = accent === '00baff' ? '#075b99' : `#${accent}`;
  const channel = (offset: number) => {
    const value = Number.parseInt(fill.slice(offset, offset + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  const luminance = 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
  const ink = (luminance + 0.05) / 0.05 >= 1.05 / (luminance + 0.05) ? '#000' : '#fff';
  // Use the same ink across the changing fill boundary. Keep the track
  // distinct even for near-white and near-black custom fills.
  const track = ink === '#000'
    ? (luminance > 0.55 ? '#adbdc9' : '#f5f8fa')
    : (luminance < 0.05 ? '#49677e' : '#102638');
  return { fill, ink, track };
}

/** Apply accent color to CSS custom properties, or reset to defaults */
export function applyAccentColor(hexColor?: string): void {
  const root = document.documentElement.style;
  if (hexColor && isValidHex(hexColor)) {
    const hsl = hexToHSL(hexColor);
    if (hsl) {
      const { fill, ink, track } = dashboardAction(hexColor);
      root.setProperty('--dashboard-action-fill', fill);
      root.setProperty('--dashboard-action-ink', ink);
      root.setProperty('--dashboard-action-track', track);
      root.setProperty('--accent-hue', String(hsl.h));
      root.setProperty('--accent-s', `${hsl.s}%`);
      root.setProperty('--accent-l', `${hsl.l}%`);
      root.setProperty('--color-accent-contrast', accentContrast(hexColor));
      return;
    }
  }
  root.removeProperty('--dashboard-action-fill');
  root.removeProperty('--dashboard-action-ink');
  root.removeProperty('--dashboard-action-track');
  root.removeProperty('--accent-hue');
  root.removeProperty('--accent-s');
  root.removeProperty('--accent-l');
  root.removeProperty('--color-accent-contrast');
}

export const defaultSettings: Settings = {
  showButtonLabels: true,
  showTips: true,
  samsungAddressBarTop: true,
  clipboardAccess: false,
};

const STORAGE_KEY = 'codeflare-settings';
const SPLASH_CURSOR_COOKIE = 'codeflare-splash-cursor';

export function loadSplashCursorEnabled(): boolean {
  return !document.cookie.split(';').some(cookie => cookie.trim() === `${SPLASH_CURSOR_COOKIE}=off`);
}

export function saveSplashCursorEnabled(enabled: boolean): void {
  document.cookie = enabled
    ? `${SPLASH_CURSOR_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax`
    : `${SPLASH_CURSOR_COOKIE}=off; Path=/; Max-Age=31536000; SameSite=Lax`;
}

export const loadSettings = (): Settings => {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    return saved ? { ...defaultSettings, ...JSON.parse(saved) } : defaultSettings;
  } catch {
    return defaultSettings;
  }
};

export const DASHBOARD_TIPS_CHANGED = 'codeflare:dashboard-tips';

export const saveSettings = (settings: Settings): void => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Apply this change to the current page even if storage is unavailable.
  }
  window.dispatchEvent(new CustomEvent(DASHBOARD_TIPS_CHANGED, { detail: settings.showTips !== false }));
};
