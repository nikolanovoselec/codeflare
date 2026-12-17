// Persist stable choices, never arbitrary CSS. Empty restores the built-in families.
export const brandFonts = [
  '', 'system', 'arial', 'georgia', 'mono',
  'inter', 'source-sans-3', 'ibm-plex-sans', 'atkinson-hyperlegible', 'manrope',
  'nunito-sans', 'source-serif-4', 'lora', 'ibm-plex-mono', 'fira-code',
] as const;
export type BrandFont = typeof brandFonts[number];
