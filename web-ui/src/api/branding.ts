import { z } from 'zod';
import { baseFetch } from './fetch-helper';

const endpoint = '/api/admin/configuration/branding';
export const brandTitlePattern = /^[ -~]{0,32}$/;
export const brandColorPattern = /^#[0-9a-f]{6}$/i;
const BrandingSchema = z.object({
  title: z.string().regex(brandTitlePattern),
  accentColor: z.string().regex(brandColorPattern).or(z.literal('')),
  iconVersion: z.string().regex(/^[0-9a-f]{64}$/).or(z.literal('')),
});
export type Branding = z.infer<typeof BrandingSchema>;
export interface BrandingPatch { title?: string; accentColor?: string; icon?: string }

export function getBranding(): Promise<Branding> {
  return baseFetch<Branding>(endpoint, {}, { credentials: 'same-origin', schema: BrandingSchema });
}

export function saveBranding(patch: BrandingPatch): Promise<Branding> {
  return baseFetch<Branding>(endpoint, { method: 'PUT', body: JSON.stringify(patch) }, {
    credentials: 'same-origin', schema: BrandingSchema,
  });
}
