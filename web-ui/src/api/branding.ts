import { z } from 'zod';
import { brandFonts, type BrandFont } from '../../../src/lib/brand-fonts';
import { baseFetch } from './fetch-helper';

const endpoint = '/api/admin/configuration/branding';
export const brandTitlePattern = /^[ -~]{0,32}$/;
export const brandColorPattern = /^#[0-9a-f]{6}$/i;
const BrandingSchema = z.object({
  fontFamily: z.enum(brandFonts).default(''),
  tipsDefault: z.boolean(),
  tipsRevision: z.number().int().nonnegative(),
  title: z.string().regex(brandTitlePattern),
  accentColor: z.string().regex(brandColorPattern).or(z.literal('')),
  iconVersion: z.string().regex(/^[0-9a-f]{64}$/).or(z.literal('')),
});
export type Branding = z.infer<typeof BrandingSchema>;
export interface BrandingPatch { tipsDefault?: boolean; fontFamily?: BrandFont; title?: string; accentColor?: string; icon?: string }

export function getBranding(): Promise<Branding> {
  return baseFetch<Branding>(endpoint, {}, { credentials: 'same-origin', schema: BrandingSchema });
}

export function resetDashboardTips(): Promise<Branding> {
  return baseFetch<Branding>(`${endpoint}/reset-tips`, { method: 'POST', body: JSON.stringify({ confirm: true }) }, {
    credentials: 'same-origin', schema: BrandingSchema,
  });
}

export function saveBranding(patch: BrandingPatch): Promise<Branding> {
  return baseFetch<Branding>(endpoint, { method: 'PUT', body: JSON.stringify(patch) }, {
    credentials: 'same-origin', schema: BrandingSchema,
  });
}
