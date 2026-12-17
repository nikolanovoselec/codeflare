import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { patchBranding, readBranding, readBrandIcon } from '../../src/lib/branding-storage.ts';

test('REQ-SETUP-032: independent branding patches preserve omitted fields in either commit order', async t => {
  const sql = new DatabaseSync(':memory:');
  t.after(() => sql.close());
  sql.exec(readFileSync(new URL('../../migrations/usage/0010_branding.sql', import.meta.url), 'utf8'));
  sql.exec(readFileSync(new URL('../../migrations/usage/0012_brand_font.sql', import.meta.url), 'utf8'));
  const db = { prepare(query) {
    const stmt = sql.prepare(query);
    const bind = (...args) => ({ async first() { return stmt.get(...args) ?? null; } });
    return { bind, ...bind() };
  } };
  assert.deepEqual({ ...await readBranding(db) }, { title: '', accentColor: '', iconVersion: '', fontFamily: '' });
  const version = 'a'.repeat(64);
  for (const patches of [[{ title: 'New' }, { icon: '', iconVersion: '' }], [{ icon: '', iconVersion: '' }, { title: 'New' }]]) {
    await patchBranding(db, { fontFamily: 'georgia', title: 'Old', accentColor: '#112233', icon: 'data', iconVersion: version });
    assert.equal(await readBrandIcon(db, version), 'data');
    await Promise.all(patches.map(patch => patchBranding(db, patch)));
    assert.deepEqual({ ...await readBranding(db) }, { title: 'New', accentColor: '#112233', iconVersion: '', fontFamily: 'georgia' });
    assert.equal(await readBrandIcon(db, version), null);
    assert.equal((await patchBranding(db, { fontFamily: '' })).fontFamily, '');
    assert.equal((await readBranding(db)).title, 'New');
  }
});
