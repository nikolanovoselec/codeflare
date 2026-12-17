// Persist stable choices, never arbitrary CSS. Empty restores the built-in families.
export const brandFonts = ['', 'system', 'arial', 'georgia', 'mono'] as const;
export type BrandFont = typeof brandFonts[number];
