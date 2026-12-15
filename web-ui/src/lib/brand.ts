import { createSignal } from 'solid-js';
import type { Branding } from '../api/branding';
import { applyAccentColor, loadSettings } from './settings';

// Vite also imports the fallback when it builds the unbranded shell.
export const WORDMARK = 'CODEFLARE';
const data = typeof document === 'undefined' ? undefined : document.documentElement.dataset;
const [branding, setBranding] = createSignal<Branding>({
  title: data?.brandTitle ? decodeURIComponent(data.brandTitle) : '',
  accentColor: data?.brandAccent || '',
  iconVersion: data?.brandIcon || '',
});
export { branding };

export function applyBranding(next: Branding): void {
  setBranding(next);
  applyAccentColor(next.accentColor || loadSettings().accentColor);
}
