import type { BrandFont, UiScale } from './brand-fonts';

type Branding = {
  fontFamily: BrandFont; uiScale: UiScale; title: string; accentColor: string; iconVersion: string;
  tipsDefault: boolean; tipsRevision: number;
};
type BrandingPatch = Partial<Pick<Branding, 'title' | 'accentColor' | 'fontFamily' | 'uiScale' | 'tipsDefault'>> &
  ({ icon: string; iconVersion: string } | { icon?: never; iconVersion?: never });

// Read presentation data only; the PNG has a separate, digest-keyed request.
const columns = `title, accent_color AS accentColor, font_family AS fontFamily, ui_scale AS uiScale, icon_version AS iconVersion,
  tips_default AS tipsDefault, tips_revision AS tipsRevision`;
type BrandingRow = Omit<Branding, 'tipsDefault'> & { tipsDefault: number };

function brandingFromRow(row: BrandingRow | null): Branding {
  if (!row) throw new Error('Branding save returned no result');
  return { ...row, tipsDefault: row.tipsDefault === 1 };
}

export async function readBranding(db: D1Database): Promise<Branding> {
  const row = await db.prepare(`SELECT ${columns} FROM deployment_branding WHERE id = 1`).first<BrandingRow>();
  return row ? brandingFromRow(row) : { title: '', accentColor: '', fontFamily: '', uiScale: 90, iconVersion: '', tipsDefault: false, tipsRevision: 0 };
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
  const saved = await db.prepare(`INSERT INTO deployment_branding (id, title, accent_color, font_family, icon_version, icon, tips_default, ui_scale)
    VALUES (1, COALESCE(?, ''), COALESCE(?, ''), COALESCE(?, ''), COALESCE(?, ''), COALESCE(?, ''), COALESCE(?, 0), COALESCE(?, 90))
    ON CONFLICT(id) DO UPDATE SET title = COALESCE(?, title), accent_color = COALESCE(?, accent_color),
      font_family = COALESCE(?, font_family), icon_version = COALESCE(?, icon_version), icon = CASE WHEN ? IS NULL THEN icon ELSE excluded.icon END,
      tips_default = COALESCE(?, tips_default), ui_scale = COALESCE(?, ui_scale)
    RETURNING ${columns}`)
    .bind(patch.title ?? null, patch.accentColor ?? null, patch.fontFamily ?? null, patch.iconVersion ?? null, patch.icon ?? null, tips, patch.uiScale ?? null,
      patch.title ?? null, patch.accentColor ?? null, patch.fontFamily ?? null, patch.iconVersion ?? null, patch.iconVersion ?? null, tips, patch.uiScale ?? null)
    .first<BrandingRow>();
  return brandingFromRow(saved);
}
