import { createSignal } from 'solid-js';
import { brandFonts } from '../../../src/lib/brand-fonts';
import type { Branding } from '../api/branding';
import { applyAccentColor, loadSettings } from './settings';

// Vite also imports the fallback when it builds the unbranded shell.
export const WORDMARK = 'CODEFLARE';
const data = typeof document === 'undefined' ? undefined : document.documentElement.dataset;
const [branding, setBranding] = createSignal<Branding>({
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
  setBranding(next);
  applyAccentColor(next.accentColor || loadSettings().accentColor);
}
