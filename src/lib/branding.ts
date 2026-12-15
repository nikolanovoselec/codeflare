import { z } from 'zod';
import { ADMIN_CONFIGURATION_KEYS } from './kv-keys';

const fields = z.object({
  title: z.string().trim().regex(/^[ -~]{0,32}$/),
  accentColor: z.string().regex(/^#[0-9a-f]{6}$/i).or(z.literal('')),
});
const maxDataUrl = 'data:image/png;base64,'.length + 4 * Math.ceil(65536 / 3);
export const brandingPatch = fields.extend({ icon: z.string().max(maxDataUrl) }).partial().strict();
const metadata = fields.extend({ iconVersion: z.string().regex(/^[0-9a-f]{64}$/).or(z.literal('')) });

export function parseBranding(saved: unknown) {
  return saved ? metadata.parse(saved) : { title: '', accentColor: '', iconVersion: '' };
}

// One KV write publishes the presentation and icon together. A document needs
// only the metadata; don't buffer or inline the image on the startup path.
export async function readBranding(kv: KVNamespace) {
  const { value, metadata: saved } = await kv.getWithMetadata(ADMIN_CONFIGURATION_KEYS.BRANDING, 'stream');
  await value?.cancel();
  return parseBranding(saved);
}

// The static validators describe the unbranded bytes, not this deployment.
async function shellBranding(response: Response, kv: KVNamespace) {
  response.headers.set('Cache-Control', 'private, no-store');
  for (const header of ['ETag', 'Last-Modified', 'Content-Length']) response.headers.delete(header);
  return readBranding(kv);
}

export async function brandedDocument(response: Response, kv: KVNamespace): Promise<Response> {
  const brand = await shellBranding(response, kv);
  if (!brand.title && !brand.accentColor && !brand.iconVersion) return response;
  const html = new HTMLRewriter().on('html[data-wordmark]', {
    element(root) {
      if (brand.title) root.setAttribute('data-brand-title', encodeURIComponent(brand.title));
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
export async function brandedManifest(response: Response, kv: KVNamespace): Promise<Response> {
  const brand = await shellBranding(response, kv);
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
