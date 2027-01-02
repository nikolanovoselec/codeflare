import { env } from 'cloudflare:workers';
import { Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppError, AuthError } from '../../lib/error-types';
import preferences from '../../routes/preferences';
import type { Env } from '../../types';
import { createMockKV } from '../helpers/mock-kv';
// @ts-expect-error Vite raw-loader module used only by the Workers test runtime.
import migration from '../../../migrations/usage/0017_guided_tours.sql?raw';

vi.mock('../../lib/access', async original => ({
  ...await original<typeof import('../../lib/access')>(),
  authenticateRequest(request: Request) {
    const owner = request.headers.get('X-Test-Owner');
    if (!owner) throw new AuthError();
    return { bucketName: owner, user: { accessTier: owner === 'pending' ? 'pending' : 'free' } };
  },
}));

const db = (env as unknown as Env).USAGE_DB;
const kv = createMockKV();
const app = new Hono<{ Bindings: Env }>();
app.route('/api/preferences', preferences);
app.onError((error, c) => {
  if (error instanceof AppError) return c.json(error.toJSON(), error.statusCode as ContentfulStatusCode);
  throw error;
});
function request(owner: string, change?: unknown) {
  return app.request('/api/preferences/tours', {
    headers: { 'X-Test-Owner': owner, 'Content-Type': 'application/json' },
    ...(change === undefined ? {} : { method: 'PATCH', body: JSON.stringify(change) }),
  }, { USAGE_DB: db, KV: kv, SAAS_MODE: 'active' } as unknown as Env);
}
async function save(owner: string, change: object) {
  expect((await request(owner, change)).status).toBe(204);
}
async function read(owner: string) {
  const response = await request(owner);
  expect(response.status).toBe(200);
  return response.json();
}

describe('guided tour preferences', () => {
  beforeAll(async () => { await db.prepare(migration).run(); });
  beforeEach(async () => { await db.prepare('DELETE FROM account_guided_tours').run(); });

  it('requires active access for reads and writes', async () => {
    for (const change of [undefined, { reset: true }]) {
      expect((await request('', change)).status).toBe(401);
      expect((await request('pending', change)).status).toBe(403);
    }
  });

  it('keeps independent tours and automatic choice across rapid steps', async () => {
    expect(await read('a')).toEqual({ automatic: true, tours: {} });
    const ids = ['dashboard', 'vibe', 'code', 'tasks', 'storage', 'github', 'switcher', 'vscode', 'settings'];
    await Promise.all([save('a', { automatic: false }), ...ids.map(tour => save('a', { tour, step: 'completed' }))]);
    for (let i = 0; i < 21; i++) await save('a', { tour: 'code', step: `new-step-${i}` });
    await save('a', { tour: 'tasks', step: 'dismissed' });
    await save('a', { tour: 'storage', step: 'a'.repeat(48) });
    const tours = { ...Object.fromEntries(ids.map(id => [id, 'completed'])), code: 'new-step-20', tasks: 'dismissed', storage: 'a'.repeat(48) };
    expect(await read('a')).toEqual({ automatic: false, tours });
    await save('a', { automatic: true });
    expect(await read('a')).toEqual({ automatic: true, tours });
  });

  it('keeps Operator tab, editor and administrator progress separate without accepting record identifiers', async () => {
    await save('a', { tour: 'operator-runs', step: 'filter' });
    await save('a', { tour: 'operator-configure', step: 'fields' });
    await save('a', { tour: 'operator-management', step: 'dismissed' });
    await save('b', { tour: 'operator-runs', step: 'completed' });
    expect((await request('a', { tour: 'operator-runs', step: 'filter', activityId: 'private' })).status).toBe(400);
    expect((await request('a', { tour: 'operator-unknown', step: 'completed' })).status).toBe(400);
    expect(await read('a')).toEqual({ automatic: true, tours: {
      'operator-runs': 'filter', 'operator-configure': 'fields', 'operator-management': 'dismissed',
    } });
    expect(await read('b')).toEqual({ automatic: true, tours: { 'operator-runs': 'completed' } });
  });

  it('resets only the authenticated owner without changing setup, tips or preferences', async () => {
    const keys = ['setup:account_id', 'dashboard-tips:a', 'user-prefs:a'];
    for (const key of keys) kv._store.set(key, 'unchanged');
    for (const owner of ['a', 'b']) {
      await save(owner, { automatic: false });
      await save(owner, { tour: 'github', step: 'connect' });
    }
    await save('a', { reset: true });
    expect(await read('a')).toEqual({ automatic: true, tours: {} });
    expect(await read('b')).toEqual({ automatic: false, tours: { github: 'connect' } });
    for (const key of keys) expect(kv._store.get(key)).toBe('unchanged');
  });

  it('rejects mixed commands, prototype keys and malformed identifiers without mutation', async () => {
    await save('a', { automatic: false });
    for (const change of [null, [], {}, { reset: false }, { automatic: 1 }, { automatic: true, reset: true },
      { reset: true, owner: 'b' }, { reset: true, ['__proto__']: {} }, { tours: {} },
      ...['unknown', '__proto__', 'constructor', 'prototype'].map(tour => ({ tour, step: 'completed' })),
      ...['', 'A', 'a_b', 'a--b', '-a', 'a-', 'a b', 'a'.repeat(49), {}, null].map(step => ({ tour: 'code', step })),
    ]) expect((await request('a', change)).status).toBe(400);
    expect(await read('a')).toEqual({ automatic: false, tours: {} });
  });
});
