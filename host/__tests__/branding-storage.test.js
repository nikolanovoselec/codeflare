import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { patchBranding, readBranding, readBrandIcon, readTipsPolicy, resetDashboardTips } from '../../src/lib/branding-storage.ts';

function brandingDatabase(t) {
  const sql = new DatabaseSync(':memory:');
  t.after(() => sql.close());
  sql.exec(readFileSync(new URL('../../migrations/usage/0010_branding.sql', import.meta.url), 'utf8'));
  sql.exec(readFileSync(new URL('../../migrations/usage/0012_brand_font.sql', import.meta.url), 'utf8'));
  const db = { prepare(query) {
    const stmt = sql.prepare(query);
    const bind = (...args) => ({ async first() { return stmt.get(...args) ?? null; } });
    return { bind, ...bind() };
  } };
  return { db, sql };
}

function migrateTips(sql) {
  sql.exec(readFileSync(new URL('../../migrations/usage/0013_dashboard_tips.sql', import.meta.url), 'utf8'));
}

test('REQ-SETUP-035: reset also works before the first branding edit', async t => {
  const { db, sql } = brandingDatabase(t);
  migrateTips(sql);
  assert.deepEqual(await readTipsPolicy(db), { tipsDefault: false, tipsRevision: 0 });
  const initial = await readBranding(db);
  assert.deepEqual(await resetDashboardTips(db), { ...initial, tipsRevision: 1 });
  assert.deepEqual(await readTipsPolicy(db), { tipsDefault: false, tipsRevision: 1 });
  assert.deepEqual(await patchBranding(db, { tipsDefault: true }), { ...initial, tipsDefault: true, tipsRevision: 1 });
});

test('REQ-SETUP-035: old branding starts with tips off and resets only invalidate personal choices', async t => {
  const { db, sql } = brandingDatabase(t);
  sql.exec("INSERT INTO deployment_branding (id, title) VALUES (1, 'Studio')");
  migrateTips(sql);
  assert.deepEqual(await readBranding(db), { title: 'Studio', accentColor: '', iconVersion: '', fontFamily: '', tipsDefault: false, tipsRevision: 0 });
  await patchBranding(db, { tipsDefault: true });
  const before = await patchBranding(db, { fontFamily: 'inter' });
  assert.deepEqual(await readTipsPolicy(db), { tipsDefault: true, tipsRevision: 0 });
  assert.equal(before.tipsDefault, true);
  assert.equal(before.tipsRevision, 0);
  assert.deepEqual(await resetDashboardTips(db), { ...before, tipsRevision: 1 });
  await Promise.all([resetDashboardTips(db), patchBranding(db, { tipsDefault: false })]);
  assert.deepEqual(await readBranding(db), { ...before, tipsDefault: false, tipsRevision: 2 });
});

test('REQ-SETUP-032: independent branding patches preserve omitted fields in either commit order', async t => {
  const { db, sql } = brandingDatabase(t);
  migrateTips(sql);
  assert.deepEqual({ ...await readBranding(db) }, { title: '', accentColor: '', iconVersion: '', fontFamily: '', tipsDefault: false, tipsRevision: 0 });
  const version = 'a'.repeat(64);
  for (const patches of [[{ title: 'New' }, { icon: '', iconVersion: '' }], [{ icon: '', iconVersion: '' }, { title: 'New' }]]) {
    await patchBranding(db, { fontFamily: 'georgia', title: 'Old', accentColor: '#112233', icon: 'data', iconVersion: version });
    assert.equal(await readBrandIcon(db, version), 'data');
    await Promise.all(patches.map(patch => patchBranding(db, patch)));
    assert.deepEqual({ ...await readBranding(db) }, { title: 'New', accentColor: '#112233', iconVersion: '', fontFamily: 'georgia', tipsDefault: false, tipsRevision: 0 });
    assert.equal(await readBrandIcon(db, version), null);
    assert.equal((await patchBranding(db, { fontFamily: '' })).fontFamily, '');
    assert.equal((await readBranding(db)).title, 'New');
  }
});
