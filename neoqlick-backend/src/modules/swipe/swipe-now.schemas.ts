import { z } from 'zod';
import { NOW_INTENTIONS, NOW_LINE_MAX, NOW_MINUTES } from './swipe-now.rules.js';

/**
 * Starting Now. Strict on purpose: a position (`lat`, `lng`, anything) is never asked, received or
 * stored (6.2.1.1 Now rule 2), so any key that is not listed answers 400.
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
