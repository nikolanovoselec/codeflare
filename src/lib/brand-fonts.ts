// Keep the picker, terminal grid and API allowlist on the same stable IDs.
const monospaceFonts = [
  ['', 'JetBrains Mono (default)'],
  ['mono', 'System monospace'],
  ['atkinson-hyperlegible-mono', 'Atkinson Hyperlegible Mono'],
  ['cascadia-code', 'Cascadia Code'],
  ['cascadia-mono', 'Cascadia Mono'],
  ['fira-code', 'Fira Code'],
  ['geist-mono', 'Geist Mono'],
  ['google-sans-code', 'Google Sans Code'],
  ['ibm-plex-mono', 'IBM Plex Mono'],
  ['inconsolata', 'Inconsolata'],
  ['intel-one-mono', 'Intel One Mono'],
  ['kode-mono', 'Kode Mono'],
  ['martian-mono', 'Martian Mono'],
  ['noto-sans-mono', 'Noto Sans Mono'],
  ['red-hat-mono', 'Red Hat Mono'],
  ['roboto-mono', 'Roboto Mono'],
  ['source-code-pro', 'Source Code Pro'],
  ['spline-sans-mono', 'Spline Sans Mono'],
  ['suse-mono', 'SUSE Mono'],
  ['victor-mono', 'Victor Mono'],
] as const;

const proportionalFonts = [
  ['system', 'System UI'],
  ['arial', 'Arial'],
  ['atkinson-hyperlegible', 'Atkinson Hyperlegible'],
  ['dm-sans', 'DM Sans'],
  ['fraunces', 'Fraunces'],
  ['georgia', 'Georgia'],
  ['ibm-plex-sans', 'IBM Plex Sans'],
  ['inter', 'Inter'],
  ['libre-baskerville', 'Libre Baskerville'],
  ['lora', 'Lora'],
  ['manrope', 'Manrope'],
  ['nunito-sans', 'Nunito Sans'],
  ['source-sans-3', 'Source Sans 3'],
  ['source-serif-4', 'Source Serif 4'],
  ['space-grotesk', 'Space Grotesk'],
] as const;

export const brandFonts = {
  monospace: monospaceFonts,
  proportional: proportionalFonts,
  ids: [...monospaceFonts, ...proportionalFonts].map(([id]) => id),
} as const;
export type BrandFont = typeof brandFonts.ids[number];

export const uiScales = [80, 90, 100, 110, 120] as const;
export type UiScale = typeof uiScales[number];
export const defaultUiScale = 90;

export interface Appearance {
  accentColor?: string;
  fontFamily?: BrandFont;
  uiScale?: UiScale;
}
