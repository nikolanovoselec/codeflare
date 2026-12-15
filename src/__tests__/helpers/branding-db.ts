import { env } from 'cloudflare:test';
import type { Env } from '../../types';
// @ts-expect-error Vite raw-loader module used only by the Workers test runtime.
import migration from '../../../migrations/usage/0010_branding.sql?raw';

export const brandingDb = (env as unknown as Env).USAGE_DB;
export async function initializeBranding() {
  await brandingDb.prepare(migration).run();
}
