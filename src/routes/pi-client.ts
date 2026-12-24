import { Hono } from 'hono';
import { authMiddleware, type AuthVariables } from '../middleware/auth';
import { allowedAgents } from '../lib/agent-allowlist';
import type { Env } from '../types';

const manifest = '/api/pi-client/manifest.json';
const modulePath = /^\/api\/pi-client\/[a-f0-9]{64}\/(?:assets|pi-web-dependencies(?:\/icu(?:\/@formatjs)?)?)\/[\w.-]+\.js$/;
export const piClient = new Hono<{ Bindings: Env; Variables: AuthVariables }>();
// Only image-owned code is shared across attachments. No user document, API
// response, plugin or dynamic path is eligible for this cache.
piClient.get('/api/pi-client/*', authMiddleware, async c => {
  const url = new URL(c.req.url);
  const metadata = url.pathname === manifest;
  if (url.search || (!metadata && !modulePath.test(url.pathname))) return c.notFound();
  if (!(await allowedAgents(c.env)).includes('pi')) return c.body(null, 403);
  const asset = await c.env.ASSETS.fetch(new Request(url));
  const type = asset.headers.get('Content-Type')?.split(';')[0];
  if (asset.status !== 200 || !(metadata ? type === 'application/json' : type === 'text/javascript' || type === 'application/javascript')) {
    return c.notFound(); // Workers Assets can return the SPA fallback with HTTP 200.
  }
  return new Response(asset.body, { headers: {
    'Content-Type': metadata ? 'application/json' : 'text/javascript',
    'Cache-Control': metadata ? 'no-store' : 'private, max-age=31536000, immutable',
    'Cross-Origin-Resource-Policy': 'same-origin',
  } });
});

export async function useMatchingClient(response: Response, url: URL, env: Env): Promise<Response> {
  if (response.headers.get('Content-Type')?.split(';')[0] !== 'text/html') return response;
  let transformed: Response;
  let matched = false;
  let links: string | undefined;
  try {
    const asset = await env.ASSETS.fetch(new Request(new URL(manifest, url)));
    if (!asset.ok || !asset.headers.get('Content-Type')?.startsWith('application/json')) return response;
    const { version, modules } = await asset.json<{ version: string; modules: string[] }>();
    if (!/^[a-f0-9]{64}$/.test(version) || !Array.isArray(modules)) return response;
    const scope = `html[data-pi-build="${version}"] head`;
    const targetFor = (path: string) => {
      const target = `/api/pi-client/${version}/${path.slice(2)}`;
      return modules.includes(target) ? target : path;
    };
    links = response.headers.get('Link')?.replace(/<(\.\/pi-web-dependencies\/[^>]+)>/g,
      (_, path: string) => `<${targetFor(path)}>`);
    const rewrite = (attr: string) => ({ element(el: Element) {
      const path = el.getAttribute(attr);
      if (!path?.startsWith('./assets/')) return;
      const target = targetFor(path);
      if (target === path) return;
      el.setAttribute(attr, target);
      if (attr === 'src') matched = true;
    } });
    transformed = new HTMLRewriter().on(`${scope} link[rel="modulepreload"]`, rewrite('href'))
      .on(`${scope} script[type="module"]`, rewrite('src')).transform(response);
  } catch { return response; } // No client artifact on older deployments.
  if (!links) return transformed;
  // Only the stock HTML shell has these hints. Finish its streaming rewrite
  // before committing headers so mismatched images keep their scoped hints.
  const body = await transformed.arrayBuffer();
  const result = new Response(body, transformed);
  if (matched) result.headers.set('Link', links);
  return result;
}
