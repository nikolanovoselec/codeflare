import { z } from 'zod';
import { tourIds, tourStepLimit, tourStepPattern } from '../../../src/lib/guided-tours';
import { baseFetch } from './fetch-helper';

export type TourProgress = { automatic: boolean; tours: Record<string, string> };
export type TourUpdate = { automatic: boolean } | { tour: string; step: string } | { reset: true };

const endpoint = '/api/preferences/tours';
const progressSchema = z.strictObject({
  automatic: z.boolean(),
  tours: z.partialRecord(z.enum(tourIds), z.string().max(tourStepLimit).regex(tourStepPattern)),
});

export function getTourProgress(): Promise<TourProgress> {
  return baseFetch<TourProgress>(endpoint, {}, { schema: progressSchema });
}

export async function updateTourProgress(change: TourUpdate): Promise<void> {
  await baseFetch(endpoint, { method: 'PATCH', body: JSON.stringify(change) });
}
