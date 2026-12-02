import { z } from 'zod';
import { NOW_INTENTIONS, NOW_LINE_MAX, NOW_MINUTES } from './swipe-now.rules.js';

/**
 * Starting Now. Strict on purpose: a position (`lat`, `lng`, anything) is never asked, received or
 * stored, so any key that is not listed answers 400.
 */
export const startNowSchema = z.strictObject({
  cityId: z.string().min(4).max(90),
  intention: z.enum(NOW_INTENTIONS),
  line: z
    .string()
    .trim()
    .max(NOW_LINE_MAX)
    .optional()
    .transform((value) => (value ? value : undefined)),
  minutes: z.union([z.literal(NOW_MINUTES[0]), z.literal(NOW_MINUTES[1])]),
});
export type StartNowInput = z.infer<typeof startNowSchema>;

/** Recording interest or pass on a Now card. */
export const nowInterestSchema = z.strictObject({
  interested: z.boolean(),
});
export type NowInterestInput = z.infer<typeof nowInterestSchema>;

/** Optional reason when the team ends a live Now availability. */
export const endNowAdminSchema = z.object({
  reason: z
    .string()
    .trim()
    .max(500)
    .optional()
    .transform((value) => (value ? value : undefined)),
});
export type EndNowAdminInput = z.infer<typeof endNowAdminSchema>;
