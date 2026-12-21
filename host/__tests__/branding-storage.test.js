import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { brandFonts } from '../../src/lib/brand-fonts.ts';
import { test } from 'node:test';
import { patchAppearance, readAppearance, deleteAppearance, patchBranding, readBranding, readBrandIcon, readTipsPolicy, resetDashboardTips } from '../../src/lib/branding-storage.ts';

function brandingDatabase(t) {
  const sql = new DatabaseSync(':memory:');
  t.after(() => sql.close());
  sql.exec(readFileSync(new URL('../../migrations/usage/0010_branding.sql', import.meta.url), 'utf8'));
  sql.exec(readFileSync(new URL('../../migrations/usage/0012_brand_font.sql', import.meta.url), 'utf8'));
  const db = { prepare(query) {
    const stmt = sql.prepare(query);
    const bind = (...args) => ({ async run() { return stmt.run(...args); }, async first() { return stmt.get(...args) ?? null; } });
    return { bind, ...bind() };
  } };
  return { db, sql };
}

function migrateBranding(sql) {
  sql.exec(readFileSync(new URL('../../migrations/usage/0013_dashboard_tips.sql', import.meta.url), 'utf8'));
  sql.exec(readFileSync(new URL('../../migrations/usage/0014_brand_ui_scale.sql', import.meta.url), 'utf8'));
  sql.exec(readFileSync(new URL('../../migrations/usage/0015_personal_appearance.sql', import.meta.url), 'utf8'));
  sql.exec(readFileSync(new URL('../../migrations/usage/0016_account_appearance.sql', import.meta.url), 'utf8'));
}

test('REQ-SETUP-032: all 35 Branding choices survive a save and reload at the selected scale', async t => {
  const { db, sql } = brandingDatabase(t);
  migrateBranding(sql);
  await patchBranding(db, { uiScale: 110 });
  assert.equal(new Set(brandFonts.ids).size, 35);
  for (const fontFamily of brandFonts.ids) {
    await patchBranding(db, { fontFamily });
    const saved = await readBranding(db);
    assert.equal(saved.fontFamily, fontFamily);
    assert.equal(saved.uiScale, 110);
  }
});

test('REQ-SETUP-036: scale defaults to 90 and survives unrelated saves and tip resets', async t => {
  const { db, sql } = brandingDatabase(t);
  sql.exec("INSERT INTO deployment_branding (id, title, font_family) VALUES (1, 'Studio', 'inter')");
  migrateBranding(sql);
  assert.equal((await readBranding(db)).uiScale, 90);
  await patchBranding(db, { uiScale: 120 });
  await patchBranding(db, { title: 'New' });
  const result = await resetDashboardTips(db);
  assert.equal(result.uiScale, 120);
  assert.equal(result.fontFamily, 'inter');
  assert.equal(result.title, 'New');
  assert.throws(() => sql.exec('UPDATE deployment_branding SET ui_scale = 95'), /CHECK/);
  assert.equal((await readBranding(db)).uiScale, 120);
});

test('REQ-SETUP-035: reset also works before the first branding edit', async t => {
  const { db, sql } = brandingDatabase(t);
  migrateBranding(sql);
  assert.deepEqual(await readTipsPolicy(db), { tipsDefault: false, tipsRevision: 0 });
  const initial = await readBranding(db);
  assert.deepEqual(await resetDashboardTips(db), { ...initial, tipsRevision: 1 });
  assert.deepEqual(await readTipsPolicy(db), { tipsDefault: false, tipsRevision: 1 });
  assert.deepEqual(await patchBranding(db, { tipsDefault: true }), { ...initial, tipsDefault: true, tipsRevision: 1 });
});

test('REQ-SETUP-035: old branding starts with tips off and resets only invalidate personal choices', async t => {
  const { db, sql } = brandingDatabase(t);
  sql.exec("INSERT INTO deployment_branding (id, title) VALUES (1, 'Studio')");
  migrateBranding(sql);
  assert.deepEqual(await readBranding(db), { title: 'Studio', accentColor: '', iconVersion: '', fontFamily: '', uiScale: 90, allowPersonalOverrides: false, tipsDefault: false, tipsRevision: 0 });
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
  migrateBranding(sql);
  assert.deepEqual({ ...await readBranding(db) }, { title: '', accentColor: '', iconVersion: '', fontFamily: '', uiScale: 90, allowPersonalOverrides: false, tipsDefault: false, tipsRevision: 0 });
  const version = 'a'.repeat(64);
  for (const patches of [[{ title: 'New' }, { icon: '', iconVersion: '' }], [{ icon: '', iconVersion: '' }, { title: 'New' }]]) {
    await patchBranding(db, { fontFamily: 'georgia', title: 'Old', accentColor: '#112233', icon: 'data', iconVersion: version });
    assert.equal(await readBrandIcon(db, version), 'data');
    await Promise.all(patches.map(patch => patchBranding(db, patch)));
    assert.deepEqual({ ...await readBranding(db) }, { title: 'New', accentColor: '#112233', iconVersion: '', fontFamily: 'georgia', uiScale: 90, allowPersonalOverrides: false, tipsDefault: false, tipsRevision: 0 });
    assert.equal(await readBrandIcon(db, version), null);
    assert.equal((await patchBranding(db, { fontFamily: '' })).fontFamily, '');
    assert.equal((await readBranding(db)).title, 'New');
  }
});

test('REQ-SETUP-032: personal overrides require opt-in and survive unrelated saves and tips resets', async t => {
  const { db, sql } = brandingDatabase(t);
  sql.exec("INSERT INTO deployment_branding (id, title, accent_color) VALUES (1, 'Studio', '#AABBCC')");
  migrateBranding(sql);
  const prior = await readBranding(db);
  assert.equal(prior.allowPersonalOverrides, false);
  assert.deepEqual(await patchBranding(db, { allowPersonalOverrides: true }), { ...prior, allowPersonalOverrides: true });
  await patchBranding(db, { fontFamily: 'inter', tipsDefault: true });
  await resetDashboardTips(db);
  assert.equal((await readBranding(db)).allowPersonalOverrides, true);
  assert.deepEqual(await patchBranding(db, { allowPersonalOverrides: false }), {
    ...prior, fontFamily: 'inter', tipsDefault: true, tipsRevision: 1,
  });
});

test('REQ-SETUP-034: account appearance inherits omitted fields and respects policy and reset', async t => {
  const { db, sql } = brandingDatabase(t);
  migrateBranding(sql);
  assert.equal(await patchAppearance(db, 'alice', { uiScale: 100 }), null);
  const defaults = await patchBranding(db, { allowPersonalOverrides: true, fontFamily: 'georgia', uiScale: 120 });
  assert.deepEqual(await readAppearance(db, 'alice'), {});
  const blue = { accentColor: '#112233' };
  assert.deepEqual(await patchAppearance(db, 'alice', blue), blue);
  await patchAppearance(db, 'bob', { uiScale: 110 });
  await patchAppearance(db, 'alice', { fontFamily: '' });
  await patchBranding(db, { allowPersonalOverrides: false });
  assert.equal(await readAppearance(db, 'alice'), undefined);
  assert.equal(await patchAppearance(db, 'alice', null), null);
  await patchBranding(db, { allowPersonalOverrides: true });
  assert.deepEqual(await readAppearance(db, 'alice'), { ...blue, fontFamily: '' });
  assert.deepEqual(await patchAppearance(db, 'alice', null), {});
  assert.deepEqual(await readAppearance(db, 'alice'), {});
  assert.deepEqual(await readAppearance(db, 'bob'), { uiScale: 110 });
  assert.deepEqual(await readBranding(db), defaults);
  await deleteAppearance(db, 'bob');
  assert.deepEqual(await readAppearance(db, 'bob'), {});
});
