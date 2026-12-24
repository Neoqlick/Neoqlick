import { z } from 'zod';
import { LIVE_TITLE_MAX } from './swipe-live.rules.js';
import { parseCursor } from './swipe-live-schedule.rules.js';

const title = z
  .string()
  .trim()
  .max(LIVE_TITLE_MAX)
  .transform((value) => value.replace(/[\r\n]+/g, ' ').trim());

/** An instant with its offset (`Z` or `+02:00`): the server keeps an instant and no zone. */
const startsAt = z.iso.datetime({ offset: true }).transform((value) => new Date(value));

export const createScheduleSchema = z.strictObject({
  /** Optional: missing, empty or only spaces is stored as `''`. */
  title: title.optional().transform((value) => value ?? ''),
  startsAt,
});
export type CreateScheduleInput = z.infer<typeof createScheduleSchema>;

export const updateScheduleSchema = z
  .strictObject({ title: title.optional(), startsAt: startsAt.optional() })
  .refine((value) => value.title !== undefined || value.startsAt !== undefined, {
    message: 'Nothing to change',
  });
export type UpdateScheduleInput = z.infer<typeof updateScheduleSchema>;

/** `<startsAt ISO>_<id>`: the values of the last card read. */
export const scheduleQuerySchema = z.object({
  after: z
    .string()
    .max(80)
    .refine((value) => parseCursor(value) !== null, { message: 'Not a cursor' })
    .transform((value) => parseCursor(value)!)
    .optional(),
});
export type ScheduleQuery = z.infer<typeof scheduleQuerySchema>;
