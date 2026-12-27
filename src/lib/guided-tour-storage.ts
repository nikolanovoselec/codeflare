import { z } from 'zod';
import { tourIds, tourStepLimit, tourStepPattern } from './guided-tours';

const tour = z.enum(tourIds);
const step = z.string().max(tourStepLimit).regex(tourStepPattern);
export const tourUpdate = z.union([
  z.strictObject({ automatic: z.boolean() }),
  z.strictObject({ tour, step }),
  z.strictObject({ reset: z.literal(true) }),
]);

export async function readTourProgress(db: D1Database, owner: string) {
  const { results } = await db.prepare('SELECT slot, value FROM account_guided_tours WHERE owner_key = ?')
    .bind(owner).all<{ slot: string; value: string }>();
  const tours: Record<string, string> = {};
  let automatic = true;
  for (const { slot, value } of results) {
    if (slot === 'automatic') automatic = value === 'true';
    else if (tour.safeParse(slot).success && step.safeParse(value).success) tours[slot] = value;
  }
  return { automatic, tours };
}

export async function deleteTourProgress(db: D1Database, owner: string): Promise<void> {
  await db.prepare('DELETE FROM account_guided_tours WHERE owner_key = ?').bind(owner).run();
}

// A single statement per command: rapid steps don't contend for a KV write or
// replace an unrelated tour from a stale preferences snapshot.
export async function patchTourProgress(db: D1Database, owner: string, change: z.infer<typeof tourUpdate>): Promise<void> {
  if ('reset' in change) return deleteTourProgress(db, owner);
  const [slot, value] = 'automatic' in change ? ['automatic', String(change.automatic)] : [change.tour, change.step];
  await db.prepare(`INSERT INTO account_guided_tours (owner_key, slot, value) VALUES (?, ?, ?)
    ON CONFLICT(owner_key, slot) DO UPDATE SET value = excluded.value WHERE value <> excluded.value`)
    .bind(owner, slot, value).run();
}
