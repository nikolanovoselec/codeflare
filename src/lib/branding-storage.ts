import type { Appearance, BrandFont, UiScale } from './brand-fonts';

type Branding = {
  fontFamily: BrandFont; uiScale: UiScale; title: string; accentColor: string; iconVersion: string;
  allowPersonalOverrides: boolean; tipsDefault: boolean; tipsRevision: number;
};
type BrandingPatch = Partial<Pick<Branding, 'title' | 'accentColor' | 'fontFamily' | 'uiScale' | 'tipsDefault' | 'allowPersonalOverrides'>> &
  ({ icon: string; iconVersion: string } | { icon?: never; iconVersion?: never });

// Read presentation data only; the PNG has a separate, digest-keyed request.
const columns = `title, accent_color AS accentColor, font_family AS fontFamily, ui_scale AS uiScale, icon_version AS iconVersion,
  tips_default AS tipsDefault, tips_revision AS tipsRevision, allow_personal_overrides AS allowPersonalOverrides`;
type BrandingRow = Omit<Branding, 'tipsDefault' | 'allowPersonalOverrides'> & { tipsDefault: number; allowPersonalOverrides: number };

function brandingFromRow(row: BrandingRow | null): Branding {
  if (!row) throw new Error('Branding save returned no result');
  return { ...row, allowPersonalOverrides: row.allowPersonalOverrides === 1, tipsDefault: row.tipsDefault === 1 };
}

export async function readBranding(db: D1Database): Promise<Branding> {
  const row = await db.prepare(`SELECT ${columns} FROM deployment_branding WHERE id = 1`).first<BrandingRow>();
  return row ? brandingFromRow(row) : { title: '', accentColor: '', fontFamily: '', uiScale: 90, iconVersion: '', allowPersonalOverrides: false, tipsDefault: false, tipsRevision: 0 };
}

export async function readTipsPolicy(db: D1Database): Promise<Pick<Branding, 'tipsDefault' | 'tipsRevision'>> {
  const row = await db.prepare('SELECT tips_default, tips_revision FROM deployment_branding WHERE id = 1')
    .first<{ tips_default: number; tips_revision: number }>();
  return { tipsDefault: row?.tips_default === 1, tipsRevision: row?.tips_revision ?? 0 };
}

export async function resetDashboardTips(db: D1Database): Promise<Branding> {
  return brandingFromRow(await db.prepare(`INSERT INTO deployment_branding (id, tips_revision) VALUES (1, 1)
    ON CONFLICT(id) DO UPDATE SET tips_revision = tips_revision + 1 RETURNING ${columns}`).first<BrandingRow>());
}

export async function readBrandIcon(db: D1Database, version: string): Promise<string | null> {
  const row = await db.prepare('SELECT icon FROM deployment_branding WHERE id = 1 AND icon_version = ?')
    .bind(version).first<{ icon: string }>();
  return row?.icon || null;
}

// NULL means omitted, '' means clear. Resolve omissions against the row at
// commit time rather than repeating an earlier read from another location.
export async function patchBranding(db: D1Database, patch: BrandingPatch): Promise<Branding> {
  const tips = patch.tipsDefault === undefined ? null : Number(patch.tipsDefault);
  const overrides = patch.allowPersonalOverrides === undefined ? null : Number(patch.allowPersonalOverrides);
  const saved = await db.prepare(`INSERT INTO deployment_branding (id, title, accent_color, font_family, icon_version, icon, tips_default, ui_scale, allow_personal_overrides)
    VALUES (1, COALESCE(?, ''), COALESCE(?, ''), COALESCE(?, ''), COALESCE(?, ''), COALESCE(?, ''), COALESCE(?, 0), COALESCE(?, 90), COALESCE(?, 0))
    ON CONFLICT(id) DO UPDATE SET title = COALESCE(?, title), accent_color = COALESCE(?, accent_color),
      font_family = COALESCE(?, font_family), icon_version = COALESCE(?, icon_version), icon = CASE WHEN ? IS NULL THEN icon ELSE excluded.icon END,
      tips_default = COALESCE(?, tips_default), ui_scale = COALESCE(?, ui_scale),
      allow_personal_overrides = COALESCE(?, allow_personal_overrides)
    RETURNING ${columns}`)
    .bind(patch.title ?? null, patch.accentColor ?? null, patch.fontFamily ?? null, patch.iconVersion ?? null, patch.icon ?? null, tips, patch.uiScale ?? null, overrides,
      patch.title ?? null, patch.accentColor ?? null, patch.fontFamily ?? null, patch.iconVersion ?? null, patch.iconVersion ?? null, tips, patch.uiScale ?? null, overrides)
    .first<BrandingRow>();
  return brandingFromRow(saved);
}

// NULL inherits a deployment default. An empty font ID explicitly selects JetBrains Mono.
type AppearanceRow = { accent_color: string | null; font_family: BrandFont | null; ui_scale: UiScale | null };
function appearanceFromRow(row: AppearanceRow): Appearance {
  const result: Appearance = {};
  if (row.accent_color !== null) result.accentColor = row.accent_color;
  if (row.font_family !== null) result.fontFamily = row.font_family;
  if (row.ui_scale !== null) result.uiScale = row.ui_scale;
  return result;
}

export async function readAppearance(db: D1Database, owner: string): Promise<Appearance | undefined> {
  const row = await db.prepare(`SELECT a.accent_color, a.font_family, a.ui_scale FROM deployment_branding b
    LEFT JOIN account_appearance a ON a.owner_key = ? WHERE b.id = 1 AND b.allow_personal_overrides = 1`)
    .bind(owner).first<AppearanceRow>();
  return row ? appearanceFromRow(row) : undefined;
}

// Check the switch in the same statement as the edit, including reset. Independent
// field edits merge at commit time, never from a stale browser or KV snapshot.
export async function patchAppearance(db: D1Database, owner: string, patch: Appearance | null): Promise<Appearance | null> {
  const row = await db.prepare(`INSERT INTO account_appearance (owner_key, accent_color, font_family, ui_scale)
    SELECT ?, ?, ?, ? FROM deployment_branding WHERE id = 1 AND allow_personal_overrides = 1
    ON CONFLICT(owner_key) DO UPDATE SET
      accent_color = CASE WHEN ? THEN NULL ELSE COALESCE(excluded.accent_color, accent_color) END,
      font_family = CASE WHEN ? THEN NULL ELSE COALESCE(excluded.font_family, font_family) END,
      ui_scale = CASE WHEN ? THEN NULL ELSE COALESCE(excluded.ui_scale, ui_scale) END
    RETURNING accent_color, font_family, ui_scale`)
    .bind(owner, patch?.accentColor ?? null, patch?.fontFamily ?? null, patch?.uiScale ?? null,
      Number(!patch), Number(!patch), Number(!patch)).first<AppearanceRow>();
  return row ? appearanceFromRow(row) : null;
}

export async function deleteAppearance(db: D1Database, owner: string): Promise<void> {
  await db.prepare('DELETE FROM account_appearance WHERE owner_key = ?').bind(owner).run();
}
