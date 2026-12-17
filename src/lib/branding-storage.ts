import type { BrandFont } from './brand-fonts';

type Branding = { fontFamily: BrandFont; title: string; accentColor: string; iconVersion: string };
type BrandingPatch = Partial<Pick<Branding, 'title' | 'accentColor' | 'fontFamily'>> &
  ({ icon: string; iconVersion: string } | { icon?: never; iconVersion?: never });

// Read presentation data only; the PNG has a separate, digest-keyed request.
export async function readBranding(db: D1Database): Promise<Branding> {
  return await db.prepare('SELECT title, accent_color AS accentColor, font_family AS fontFamily, icon_version AS iconVersion FROM deployment_branding WHERE id = 1')
    .first<Branding>() ?? { title: '', accentColor: '', fontFamily: '', iconVersion: '' };
}

export async function readBrandIcon(db: D1Database, version: string): Promise<string | null> {
  const row = await db.prepare('SELECT icon FROM deployment_branding WHERE id = 1 AND icon_version = ?')
    .bind(version).first<{ icon: string }>();
  return row?.icon || null;
}

// NULL means omitted, '' means clear. Resolve omissions against the row at
// commit time rather than repeating an earlier read from another location.
export async function patchBranding(db: D1Database, patch: BrandingPatch): Promise<Branding> {
  const saved = await db.prepare(`INSERT INTO deployment_branding (id, title, accent_color, font_family, icon_version, icon)
    VALUES (1, COALESCE(?, ''), COALESCE(?, ''), COALESCE(?, ''), COALESCE(?, ''), COALESCE(?, ''))
    ON CONFLICT(id) DO UPDATE SET title = COALESCE(?, title), accent_color = COALESCE(?, accent_color),
      font_family = COALESCE(?, font_family), icon_version = COALESCE(?, icon_version), icon = CASE WHEN ? IS NULL THEN icon ELSE excluded.icon END
    RETURNING title, accent_color AS accentColor, font_family AS fontFamily, icon_version AS iconVersion`)
    .bind(patch.title ?? null, patch.accentColor ?? null, patch.fontFamily ?? null, patch.iconVersion ?? null, patch.icon ?? null,
      patch.title ?? null, patch.accentColor ?? null, patch.fontFamily ?? null, patch.iconVersion ?? null, patch.iconVersion ?? null)
    .first<Branding>();
  if (!saved) throw new Error('Branding save returned no result');
  return saved;
}
