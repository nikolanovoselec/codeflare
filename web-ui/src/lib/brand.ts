import { createSignal } from 'solid-js';
import { brandFonts, defaultUiScale, monospaceFonts, uiScales } from '../../../src/lib/brand-fonts';
import type { Branding } from '../api/branding';
import { applyAccentColor, loadSettings } from './settings';

// Vite also imports the fallback when it builds the unbranded shell.
export const WORDMARK = 'CODEFLARE';
const data = typeof document === 'undefined' ? undefined : document.documentElement.dataset;
export function readUiScale() {
  return uiScales.find(scale => String(scale) === data?.brandScale) ?? defaultUiScale;
}

// Only fixed-pitch faces can render a terminal grid without clipping wide glyphs.
export function terminalFontFamily(font: string | undefined): string {
  const selected = monospaceFonts.find(([id]) => id === font);
  const face = font === 'mono' ? 'monospace'
    : selected?.[0] ? `'Brand ${selected[1]}'` : "'JetBrains Mono'";
  return `${face}, 'Fira Code', 'SF Mono', Menlo, Monaco, 'Courier New', 'Noto Color Emoji', 'Apple Color Emoji', 'Segoe UI Emoji', 'Noto Sans Symbols 2', 'Segoe UI Symbol', 'Apple Symbols', monospace`;
}

const [branding, setBranding] = createSignal<Branding>({
  uiScale: readUiScale(),
  title: data?.brandTitle ? decodeURIComponent(data.brandTitle) : '',
  fontFamily: brandFonts.find(font => font === data?.brandFont) ?? '',
  accentColor: data?.brandAccent || '',
  iconVersion: data?.brandIcon || '',
  tipsDefault: data?.brandTips === 'true',
  tipsRevision: Number(data?.brandTipsRevision ?? 0),
});
export { branding };

export function applyBranding(next: Branding): void {
  if (next.fontFamily) document.documentElement.dataset.brandFont = next.fontFamily;
  else delete document.documentElement.dataset.brandFont;
  if (next.uiScale === defaultUiScale) delete document.documentElement.dataset.brandScale;
  else document.documentElement.dataset.brandScale = String(next.uiScale);
  setBranding(next);
  applyAccentColor(next.accentColor || loadSettings().accentColor);
}
