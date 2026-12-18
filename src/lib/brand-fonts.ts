// Persist stable choices, never arbitrary CSS. Empty restores the built-in families.
export const brandFonts = [
  '', 'system', 'arial', 'georgia', 'mono',
  'inter', 'source-sans-3', 'ibm-plex-sans', 'atkinson-hyperlegible', 'manrope',
  'nunito-sans', 'source-serif-4', 'lora', 'ibm-plex-mono', 'fira-code',
] as const;
export type BrandFont = typeof brandFonts[number];

export const uiScales = [80, 90, 100, 110, 120] as const;
export type UiScale = typeof uiScales[number];
export const defaultUiScale = 90;
