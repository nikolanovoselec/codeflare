// Access the binding directly: cloudflare:test loads the whole Worker during mock setup.
import { env } from 'cloudflare:workers';
import type { Env } from '../../types';
// @ts-expect-error Vite raw-loader module used only by the Workers test runtime.
import migration from '../../../migrations/usage/0010_branding.sql?raw';

// @ts-expect-error Vite raw-loader module used only by the Workers test runtime.
import fontMigration from '../../../migrations/usage/0012_brand_font.sql?raw';

// @ts-expect-error Vite raw-loader module used only by the Workers test runtime.
import tipsMigration from '../../../migrations/usage/0013_dashboard_tips.sql?raw';

// @ts-expect-error Vite raw-loader module used only by the Workers test runtime.
import scaleMigration from '../../../migrations/usage/0014_brand_ui_scale.sql?raw';

// @ts-expect-error Vite raw-loader module used only by the Workers test runtime.
import appearanceMigration from '../../../migrations/usage/0015_personal_appearance.sql?raw';

// @ts-expect-error Vite raw-loader module used only by the Workers test runtime.
import accountMigration from '../../../migrations/usage/0016_account_appearance.sql?raw';

export const brandingDb = (env as unknown as Env).USAGE_DB;
export async function initializeBranding() {
  await brandingDb.prepare(migration).run();
  await brandingDb.prepare(fontMigration).run();
  await brandingDb.exec(tipsMigration);
  await brandingDb.prepare(scaleMigration).run();
  await brandingDb.prepare(appearanceMigration).run();
  await brandingDb.prepare(accountMigration).run();
}
