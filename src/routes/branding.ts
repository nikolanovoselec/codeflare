import { Buffer } from 'node:buffer';
import { installIcon } from '../lib/brand-install-icon';
import { Hono } from 'hono';
import type { Env } from '../types';
import { authMiddleware, type AuthVariables } from '../middleware/auth';
import { readBrandIcon } from '../lib/branding-storage';

export const brandingIcons = new Hono<{ Bindings: Env; Variables: AuthVariables }>();
brandingIcons.get('/icon/:version', authMiddleware, async c => {
  const version = c.req.param('version');
  if (!version || !/^[a-f0-9]{64}$/.test(version)) return c.notFound();
  const value = await readBrandIcon(c.env.USAGE_DB, version);
  if (!value) return c.notFound();
  return new Response(Buffer.from(value, 'base64'), { headers: {
    'Content-Type': 'image/png', 'Cache-Control': 'private, max-age=31536000, immutable',
  } });
});

// Like the bundled /icon-192.png and /icon-512.png, install assets must be
// available to the OS without app cookies. Only the current digest resolves.
export async function mobileBrandIcon(path: string, db: D1Database): Promise<Response> {
  const match = /^\/branding\/([a-f0-9]{64})\/(192|512)\.png$/.exec(path);
  if (!match) return new Response(null, { status: 404 });
  const value = await readBrandIcon(db, match[1]);
  if (!value) return new Response(null, { status: 404 });
  const png = await installIcon(Buffer.from(value, 'base64'), match[2] === '192' ? 192 : 512);
  return new Response(new Uint8Array(png), { headers: {
    'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=31536000, immutable',
  } });
}
