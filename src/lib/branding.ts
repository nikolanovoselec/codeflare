import { z } from 'zod';
import { brandFonts, defaultUiScale, uiScales } from './brand-fonts';
import { readBranding } from './branding-storage';

const fields = z.object({
  fontFamily: z.enum(brandFonts.ids),
  uiScale: z.literal(uiScales),
  tipsDefault: z.boolean(),
  allowPersonalOverrides: z.boolean(),
  title: z.string().trim().regex(/^[ -~]{0,32}$/),
  accentColor: z.string().regex(/^#[0-9a-f]{6}$/i).or(z.literal('')),
});
export const appearancePatch = fields.pick({ fontFamily: true, uiScale: true }).extend({
  accentColor: z.string().regex(/^#[0-9a-f]{6}$/i),
}).partial().strict().refine(value => Object.keys(value).length > 0, 'Choose an appearance setting');
const maxDataUrl = 'data:image/png;base64,'.length + 4 * Math.ceil(65536 / 3);
export const brandingPatch = fields.extend({ icon: z.string().max(maxDataUrl) }).partial().strict();
export const tipsReset = z.object({ confirm: z.literal(true) }).strict();
const metadata = fields.extend({ tipsRevision: z.number().int().nonnegative(), iconVersion: z.string().regex(/^[0-9a-f]{64}$/).or(z.literal('')) });

// The static validators describe the unbranded bytes, not this deployment.
async function shellBranding(response: Response, db: D1Database) {
  response.headers.set('Cache-Control', 'private, no-store');
  for (const header of ['ETag', 'Last-Modified', 'Content-Length']) response.headers.delete(header);
  return metadata.parse(await readBranding(db));
}

export async function brandedDocument(response: Response, db: D1Database): Promise<Response> {
  const brand = await shellBranding(response, db);
  if (brand.uiScale === defaultUiScale && !brand.title && !brand.accentColor && !brand.fontFamily && !brand.iconVersion && !brand.allowPersonalOverrides && !brand.tipsDefault && !brand.tipsRevision) return response;
  const html = new HTMLRewriter().on('html[data-wordmark]', {
    element(root) {
      if (brand.title) root.setAttribute('data-brand-title', encodeURIComponent(brand.title));
      if (brand.uiScale !== defaultUiScale) root.setAttribute('data-brand-scale', String(brand.uiScale));
      if (brand.fontFamily) root.setAttribute('data-brand-font', brand.fontFamily);
      if (brand.allowPersonalOverrides) root.setAttribute('data-brand-overrides', 'true');
      if (brand.tipsDefault) root.setAttribute('data-brand-tips', 'true');
      if (brand.tipsRevision) root.setAttribute('data-brand-tips-revision', String(brand.tipsRevision));
      if (brand.accentColor) root.setAttribute('data-brand-accent', brand.accentColor);
      if (brand.iconVersion) root.setAttribute('data-brand-icon', brand.iconVersion);
    },
  });
  if (brand.title) {
    html.on('title', { element(node) { node.setInnerContent(brand.title); } });
    html.on('head', { element(head) {
      const title = brand.title.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
      head.append(`<meta name="apple-mobile-web-app-title" content="${title}">`, { html: true });
    } });
  }
  if (brand.iconVersion) {
    html.on('link[rel="apple-touch-icon"]', { element(link) {
      link.setAttribute('href', `/branding/${brand.iconVersion}/192.png`);
    } });
  }
  return html.transform(response);
}

// Keep the manifest URL, start_url and scope stable across brand changes.
export async function brandedManifest(response: Response, db: D1Database): Promise<Response> {
  const brand = await shellBranding(response, db);
  if (!brand.title && !brand.iconVersion) return response;
  const manifest = await response.json<Record<string, unknown>>();
  if (brand.title) {
    manifest.name = brand.title;
    manifest.short_name = brand.title;
  }
  if (brand.iconVersion) {
    manifest.icons = [192, 512].map(size => ({
      src: `/branding/${brand.iconVersion}/${size}.png`, sizes: `${size}x${size}`, type: 'image/png',
    }));
  }
  response.headers.delete('Content-Encoding');
  return new Response(JSON.stringify(manifest), { headers: response.headers });
}
