import { z } from 'zod';
import { PLACE_COUNTRIES } from '../../../common/countries.js';
import { OSM_BULK_MAX } from './osm.constants.js';
import { OSM_FIELDS } from './osm.rules.js';

const flag = (value: unknown) => (value === 'true' ? true : value === 'false' ? false : value);

/** `POST runs`: dry run and accept-shrink do not go together. */
export const startRunSchema = z
  .object({
    countryCode: z.enum(PLACE_COUNTRIES),
    dryRun: z.boolean().default(false),
    force: z.boolean().default(false),
    acceptShrink: z.boolean().default(false),
  })
  .refine((value) => !(value.dryRun && value.acceptShrink), {
    message: 'acceptShrink is for a real run',
    path: ['acceptShrink'],
  });
export type StartRunInput = z.infer<typeof startRunSchema>;

export const runsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
export type RunsQuery = z.infer<typeof runsQuerySchema>;

export const venuesQuerySchema = z.object({
  country: z.enum(PLACE_COUNTRIES).optional(),
  state: z.enum(['PENDING', 'LINKED', 'DUPLICATE', 'SKIPPED']).optional(),
  change: z.enum(['NONE', 'CHANGED', 'GONE', 'NO_LONGER_QUALIFIES', 'FLAGGED']).optional(),
  kind: z.enum(['SAUNA', 'BAR_CLUB', 'CINEMA']).optional(),
  needsCity: z.preprocess(flag, z.boolean()).optional(),
  page: z.coerce.number().int().min(1).default(1),
});
export type VenuesQuery = z.infer<typeof venuesQuerySchema>;

export const resolveSchema = z.object({ action: z.enum(['merge', 'skip', 'create']) });
export type ResolveInput = z.infer<typeof resolveSchema>;

export const applySchema = z.object({
  fields: z
    .array(z.enum(OSM_FIELDS as [string, ...string[]]))
    .min(1)
    .transform((fields) => [...new Set(fields)]),
});
export type ApplyInput = z.infer<typeof applySchema>;

export const bulkSchema = z
  .object({
    action: z.enum(['approve', 'reject', 'keep']),
    ids: z.array(z.uuid()).min(1).max(OSM_BULK_MAX),
    reason: z.string().trim().min(5).max(500).optional(),
  })
  .refine((value) => value.action !== 'reject' || value.reason !== undefined, {
    message: 'A reason is required to reject',
    path: ['reason'],
  });
export type BulkInput = z.infer<typeof bulkSchema>;
